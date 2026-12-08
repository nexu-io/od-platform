import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { STARTUP_ASSET } from "../registry/document-startup.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const script = fileURLToPath(new URL("./check-first-load.ts", import.meta.url));
const entry = 'export const shell = "start";';
const shared = 'export const shared = "catalog helper";';
const catalog = 'export const shell = { title: "OpenDesign" };';
const stylesheet = ":root { color-scheme: dark; }";
const html = `
  <!-- <link rel="modulepreload" href="/assets/missing.js"> -->
  <script src='/assets/entry.js' crossorigin type="module"></script>
  <link href="./assets/shared.js?hash=1" rel=modulepreload>
  <link data-od-host rel="stylesheet" href="/assets/entry.css#style">
`;

function fixture(dir: string, additionalHtml = "", lazyCss = ".editor { color: red; }") {
  mkdirSync(join(dir, "assets"));
  mkdirSync(join(dir, ".vite"));
  writeFileSync(join(dir, "index.html"), html + additionalHtml);
  writeFileSync(
    join(dir, ".vite/manifest.json"),
    JSON.stringify({
      "index.html": { file: "assets/entry.js", isEntry: true },
      "src/i18n/locales/zh-CN.json": { file: "assets/a938.js", imports: ["_shared.js"] },
      "src/i18n/locales/en.json": { file: "assets/zh-CN-is-not-this-file.js" },
      "_shared.js": { file: "assets/shared.js" },
      "src/editor.ts": { file: "assets/feature.js", css: ["assets/editor.css"] },
    }),
  );
  const assets = {
    "entry.js": entry,
    "shared.js": shared,
    "a938.js": catalog,
    "zh-CN-is-not-this-file.js": 'export const shell = { title: "OpenDesign in English" };',
    "entry.css": stylesheet,
    "feature.js": "export const editor = true;",
    "editor.css": lazyCss,
  };
  for (const [file, contents] of Object.entries(assets)) {
    writeFileSync(join(dir, "assets", file), contents);
  }
  return (...args: string[]) =>
    spawnSync(process.execPath, [script, "--dir", dir, "--json", ...args], { encoding: "utf8" });
}

it("measures entry assets and the manifest catalog once each", () => {
  using dir = tempDirectory("check-first-load-");
  const result = fixture(dir.path)("--forbid-entry-pattern", "editor");
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  const firstLoad = [entry, shared, stylesheet, catalog];
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({
    locale: "zh-CN",
    limits: { rawBytes: 2359296, gzipBytes: 665600 },
    firstLoad: {
      total: {
        rawBytes: firstLoad.reduce((bytes, asset) => bytes + Buffer.byteLength(asset), 0),
        gzipBytes: firstLoad.reduce(
          (bytes, asset) => bytes + gzipSync(asset, { level: 9 }).length,
          0,
        ),
      },
      files: [
        { file: "assets/entry.js" },
        { file: "assets/shared.js" },
        { file: "assets/entry.css" },
        { file: "assets/a938.js" },
      ],
    },
    lazy: {
      files: [
        { file: "assets/editor.css" },
        { file: "assets/feature.js" },
        { file: "assets/zh-CN-is-not-this-file.js" },
      ],
    },
    violations: [],
  });
});

it("budgets different product preloads on their respective pages", () => {
  using dir = tempDirectory("check-first-load-pages-");
  const check = fixture(dir.path);
  const base = JSON.parse(check().stdout).firstLoad.total.rawBytes;
  const productModule = "x".repeat(1500);
  const limit = base + productModule.length;
  writeFileSync(join(dir.path, "assets/alpha.js"), productModule);
  writeFileSync(join(dir.path, "assets/bravo.js"), productModule);
  writeFileSync(
    join(dir.path, STARTUP_ASSET),
    JSON.stringify({
      alpha: { preload: ["/assets/alpha.js"] },
      bravo: { preload: ["/assets/bravo.js"] },
    }),
  );

  const allowed = check("--max-raw-bytes", String(limit));
  expect(allowed.status).toBe(0);
  expect(JSON.parse(allowed.stdout)).toMatchObject({ firstLoad: { total: { rawBytes: limit } } });

  const refused = check("--max-raw-bytes", String(limit - 1));
  expect(refused.status).toBe(1);
  expect(JSON.parse(refused.stdout).violations).toEqual([
    expect.stringContaining("First load raw size on /alpha"),
    expect.stringContaining("First load raw size on /bravo"),
  ]);
});

it.each([
  ["raw", "--max-raw-bytes"],
  ["gzip", "--max-gzip-bytes"],
])("fails when the %s budget is exceeded", (size, flag) => {
  using dir = tempDirectory("check-first-load-");
  const result = fixture(dir.path)(flag, "1");
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout).violations).toEqual([
    expect.stringMatching(new RegExp(`First load ${size} size is .* exceeding 1 B`)),
  ]);
});

it.each([
  '<script type="module" src="/assets/feature.js"></script>',
  '<link rel="modulepreload" href="/assets/feature.js">',
])("rejects the forbidden chunk in %s", (tag) => {
  using dir = tempDirectory("check-first-load-");
  const result = fixture(dir.path, tag)("--forbid-entry-pattern", "editor");
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout).violations).toEqual([
    "assets/feature.js matches forbidden entry pattern /editor/",
  ]);
});

it("rejects a different catalog when it becomes an entry preload", () => {
  using dir = tempDirectory("check-first-load-");
  const check = fixture(
    dir.path,
    '<link rel="modulepreload" href="/assets/zh-CN-is-not-this-file.js">',
  );
  const result = check();
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout).violations).toEqual([
    "src/i18n/locales/en.json is in the first load alongside zh-CN",
  ]);
  expect(check("--locale", "en").status).toBe(0);
});

it("rejects Lightning CSS fallbacks even in lazy styles", () => {
  using dir = tempDirectory("check-first-load-");
  const result = fixture(dir.path, "", ".editor { color: var(--lightningcss-light); }")();
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout).violations).toEqual([
    "assets/editor.css contains 1 --lightningcss- occurrences",
  ]);
});

it("includes only the explicit Explore route hints in the existing document budget", () => {
  using dir = tempDirectory("check-first-load-motion-explore-");
  const check = fixture(dir.path);
  const base = JSON.parse(check().stdout).firstLoad.total.rawBytes;
  for (const file of ["mount.js", "explore.js", "explore.css", "dependency.js", "route-only.js"]) {
    writeFileSync(join(dir.path, "assets", file), "x".repeat(500));
  }
  writeFileSync(
    join(dir.path, STARTUP_ASSET),
    JSON.stringify({
      motion: {
        preload: ["/assets/mount.js"],
        explore: {
          mount: "/assets/mount.js",
          explore: "/assets/explore.js",
          explorePreload: "/assets/explore.js",
          assets: ["mount.js", "explore.js", "explore.css", "dependency.js", "route-only.js"].map(
            (file) => ({
              path: `/assets/${file}`,
              bytes: 500,
              gzipBytes: 26,
              depth: 1,
              routeOnly:
                file === "explore.js" || file === "route-only.js" || file === "explore.css",
            }),
          ),
        },
      },
    }),
  );
  expect(check("--forbid-entry-pattern", "dependency").status).toBe(1);
  const limit = base + 2000;
  const allowed = check("--max-raw-bytes", String(limit));
  expect(allowed.status).toBe(0);
  expect(JSON.parse(allowed.stdout)).toMatchObject({
    firstLoadProduct: "motion/explore",
    firstLoad: { total: { rawBytes: limit } },
  });
  const refused = check("--max-raw-bytes", String(limit - 1));
  expect(refused.status).toBe(1);
  expect(JSON.parse(refused.stdout).violations).toEqual([
    expect.stringContaining("First load raw size on /motion/explore"),
  ]);
  const startupPath = join(dir.path, STARTUP_ASSET);
  const startup = JSON.parse(readFileSync(startupPath, "utf8"));
  startup.motion.explore.assets.push({
    path: "/assets/zh-CN-is-not-this-file.js",
    bytes: 50,
    gzipBytes: 50,
    depth: 2,
    routeOnly: false,
  });
  writeFileSync(startupPath, JSON.stringify(startup));
  expect(check().status).toBe(1);
  expect(JSON.parse(check().stdout).violations).toContain(
    "src/i18n/locales/en.json is in the first load alongside zh-CN on /motion/explore",
  );
  startup.motion.explore.assets[0].gzipBytes = 850_001;
  writeFileSync(startupPath, JSON.stringify(startup));
  const overBudget = check();
  expect(overBudget.status).toBe(1);
  expect(overBudget.stderr).toContain("Motion Explore static closure exceeds startup budget");
});
