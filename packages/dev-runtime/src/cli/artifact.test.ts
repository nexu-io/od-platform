import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkArtifact, Findings } from "./artifact.ts";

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
    "app.js": 'import "./a.js"; export * from "./b.js"; import("./lazy.js");',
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
  expect(result.totalGzipBytes).toBe(sum(Object.values(files)));
  expect(result.totalGzipBytes).toBeGreaterThan(result.budget);
  expect(result.files).not.toHaveProperty("app.js.map");
});

const sum = (items: string[], level?: number) =>
  items.reduce((size, value) => size + gzipSync(value, { level }).length, 0);
