import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkArtifact, checkSource, Findings } from "./artifact.ts";
import { checkPackage } from "./check-package.ts";
import type { ProductManifest } from "@opendesignai/contracts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "od-artifact-"));
  mkdirSync(join(root, "dist"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function inspect(files: Record<string, string | Buffer>, budget = 102_400) {
  const findings = new Findings();
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(root, "dist", name), content);
  const sizes = await checkArtifact(root, [join(root, "dist/app.js")], budget, "opentv", findings);
  return { ...sizes, errors: [...findings.errors] };
}

const property = (name: string, inherits = false) =>
  `@property --${name}{syntax:"<number>";inherits:${inherits};initial-value:0}`;

it.each([
  ':where([data-od-product="opentv"]) .clip {color:red}',
  "@keyframes opentv-fade {to {opacity:0}}",
  property("opentv-progress"),
  Array.from({ length: 68 }, (_, i) => property("opentv-step-" + i)).join(""),
])("accepts product-scoped CSS %#", async (css) => {
  expect((await inspect({ "app.js": "", "style.css": css })).errors).toEqual([]);
});

it.each([
  ":where([data-od-product=opentv], .other) .clip",
  ":where([data-od-product=opentv]) + .other",
  ":where([data-od-product=other])",
])("rejects an escaping root %s", async (selector) => {
  const result = await inspect({ "app.js": "", "style.css": selector + "{color:red}" });
  expect(result.errors.join()).toContain("CSS must be anchored");
});

const large = 'export default "' + randomBytes(120_000).toString("base64") + '";';

it("reports every invalid registration, import and budget violation together", async () => {
  const result = await inspect({
    "app.js": 'import "./large.js"; import("unbundled");',
    "large.js": large,
    "clip.css": property("other-a") + property("other-b") + property("opentv-inherited", true),
    "other.css": "@keyframes other-fade {to {opacity:0}}",
    "media.bin": randomBytes(2_000_000),
  });
  for (const rule of [
    "@property --other-a",
    "@property --other-b",
    "@property --opentv-inherited",
    "@keyframes other-fade",
    "artifact imports",
    "artifact budget",
    "dist budget",
  ])
    expect(result.errors.join()).toContain(rule);
});

it("counts static imports, re-exports, cycles and standalone CSS once, deferring lazy styles and chunks", async () => {
  const eager = {
    "app.js": 'import "./a.js"; export * from "./b.js"; const load = () => import("./lazy.js");',
    "a.js": 'import "./app.js"; import "./a.css";',
    "b.js": "export const clip = 1;",
    "a.css": "[data-od-product=opentv]{color:red}",
    "standalone.css": property("opentv-step"),
  };
  const files = {
    ...eager,
    "lazy.js": 'import "./lazy.css";' + large,
    "lazy.css": property("opentv-lazy"),
  };
  const result = await inspect({ ...files, "app.js.map": randomBytes(1000) });
  expect(result.errors).toEqual([]);
  expect(result.gzipBytes).toBe(sum(Object.values(eager), 9));
  expect(result.totalGzipBytes).toBe(sum(Object.values(files), 9));
  expect(result.totalGzipBytes).toBeGreaterThan(result.budget);
  expect(result.files).not.toHaveProperty("app.js.map");
});

const sum = (items: string[], level: number) =>
  items.reduce((size, value) => size + gzipSync(value, { level }).length, 0);

it("follows mixed-case script extensions and checks uppercase CSS", async () => {
  const result = await inspect({
    "app.js": 'import "./hop.JS"; import "./file.bin";',
    "hop.JS": 'import "./large.mJs";',
    "large.mJs": large,
    "file.bin": "",
    "style.CSS": property("other-size"),
    "ignore.MAP": randomBytes(200),
  });
  expect(result.gzipBytes).toBeGreaterThan(result.budget);
  expect(result.errors.join()).toContain("supported extension");
  expect(result.errors.join()).toContain("@property --other-size");
  expect(Object.keys(result.files)).not.toContain("ignore.MAP");
});

it("does not let dead code hide standalone or statically imported styles", async () => {
  const entry = 'import "./static.css"; const load = () => import("./lazy.js");';
  const styles = {
    "static.css": property("opentv-size"),
    "standalone.css": property("opentv-color"),
  };
  const result = await inspect({
    "app.js": entry,
    ...styles,
    "dead.js": 'import "./standalone.css";',
    "lazy.js": 'import "./static.css";',
  });
  expect(result.errors).toEqual([]);
  expect(result.gzipBytes).toBe(sum([entry, ...Object.values(styles)], 9));
});

it.each(['import("./large.js")', 'await import("./large.js")', 'export {} from "./large.js"'])(
  "counts %s during module evaluation",
  async (entry) => {
    const result = await inspect({ "app.js": entry, "large.js": large });
    expect(result.errors.join()).toContain("artifact budget");
    expect(result.gzipBytes).toBe(sum([entry, large], 9));
  },
);

it("checks side-effect re-exports against the import boundary", async () => {
  const result = await inspect({
    "app.js": 'export {} from "../other.js"; export {} from "unbundled";',
  });
  expect(result.errors.join()).toContain("inside dist");
  expect(result.errors.join()).toContain("must be bundled");
});

it("normalizes entries under a symlinked parent and rejects entries outside dist", async () => {
  const dir = join(root, "package");
  mkdirSync(join(dir, "dist"), { recursive: true });
  const alias = join(root, "alias");
  symlinkSync(dir, alias, "dir");
  writeFileSync(join(dir, "dist/app.js"), large);
  const entry = join(alias, "dist/app.js");
  const findings = new Findings();
  const result = await checkArtifact(alias, [entry], 102_400, "opentv", findings);
  expect(result.gzipBytes).toBe(gzipSync(large, { level: 9 }).length);
  expect([...findings.errors]).toHaveLength(1);
  expect([...findings.errors][0]).toContain("artifact budget");
  const outside = join(dir, "outside.js");
  writeFileSync(outside, "");
  await checkArtifact(alias, [outside], 102_400, "opentv", findings);
  expect([...findings.errors].join()).toContain("within dist");
});

it("refuses external src and dist directories before reading files", async () => {
  const pkg = join(root, "pkg");
  mkdirSync(pkg);
  const outside = join(root, "dist");
  writeFileSync(join(outside, "outside.js"), 'import("external")');
  for (const name of ["src", "dist"]) symlinkSync(outside, join(pkg, name), "dir");
  const findings = new Findings();
  checkSource(pkg, findings);
  const result = await checkArtifact(pkg, [], 102_400, "opentv", findings);
  expect(result.files).toEqual({});
  expect([...findings.errors]).toEqual([
    "src must resolve to a directory inside the package",
    "dist must resolve to a directory inside the package",
  ]);
});

it("skips nested links to external directories in both checked trees", async () => {
  const pkg = join(root, "pkg");
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "external.js"), "export const broken =");
  for (const tree of ["src", "dist"]) {
    const dir = join(pkg, tree, "nested");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "local.js"), "export {};");
    symlinkSync(outside, join(dir, "alias"), "dir");
  }
  const findings = new Findings();
  checkSource(pkg, findings);
  const report = await checkArtifact(pkg, [], 102_400, "opentv", findings);
  expect(Object.keys(report.files)).toEqual(["nested/local.js"]);
  expect([...findings.errors]).toEqual(
    ["src", "dist"].map(
      (tree) => `symlinks are not allowed in checked trees: ${join(tree, "nested", "alias")}`,
    ),
  );
});

it("reports both directory cycles without following either one", () => {
  const dist = join(root, "dist");
  symlinkSync(root, join(dist, "a"), "dir");
  symlinkSync(dist, join(dist, "b"), "dir");
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      const { checkArtifact, Findings } = await import(process.argv[1]);
      const findings = new Findings();
      const report = await checkArtifact(process.argv[2], [], 102400, "opentv", findings);
      console.log(JSON.stringify({ errors: [...findings.errors].sort(), files: report.files }));
    `,
      new URL("./artifact.ts", import.meta.url).href,
      root,
    ],
    { encoding: "utf8", timeout: 4000, killSignal: "SIGKILL" },
  );
  expect(JSON.parse(output)).toEqual({
    errors: ["a", "b"].map(
      (name) => `symlinks are not allowed in checked trees: ${join("dist", name)}`,
    ),
    files: {},
  });
});

it("collects symlinks and raw size violations alongside CSS errors", async () => {
  const dist = join(root, "dist");
  symlinkSync(root, join(dist, "cycle"), "dir");
  for (let i = 0; i < 6; i++) {
    const file = join(dist, "z" + i + ".bin");
    writeFileSync(file, "");
    truncateSync(file, 16 * 1024 * 1024 + (i === 0 ? 1 : 0));
  }
  const result = await inspect({ "app.js": "", "bad.css": property("wrong-color") });
  for (const reason of ["symlinks", "raw file", "raw tree", "@property --wrong-color"])
    expect(result.errors.join()).toContain(reason);
  expect(Object.keys(result.files)).not.toContain("z0.bin");
  expect(Object.keys(result.files)).not.toContain("z5.bin");
});

it("keeps independent package, missing export and tree diagnostics", async () => {
  const manifest: ProductManifest = {
    specVersion: "1",
    name: "opentv",
    version: "1.0.0",
    od: { kind: "product", capabilities: [], app: { mount: { expose: "./App", version: "1" } } },
  };
  const path = join(root, "open-design.json");
  writeFileSync(path, JSON.stringify(manifest));
  const check = () => checkPackage(root, path, manifest, undefined, {}, new Findings());
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "opentv",
      version: "1.0.0",
      exports: { "./open-design.json": "./gone.json", "./App": "./dist/gone.js" },
    }),
  );
  writeFileSync(join(root, "dist/bad.CSS"), property("other-a"));
  await expect(check()).rejects.toThrow(/gone.json[\s\S]*gone.js[\s\S]*@property --other-a/);
  rmSync(join(root, "dist"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: manifest.name,
      version: manifest.version,
      exports: { "./open-design.json": "./open-design.json", "./App": "./src/app.js" },
    }),
  );
  await expect(check()).rejects.toThrow(
    /ENOENT.*dist[\s\S]*package must export \.\/App within dist/,
  );
  rmSync(join(root, "package.json"));
  await expect(check()).rejects.toThrow(/package.json[\s\S]*dist/);
});
