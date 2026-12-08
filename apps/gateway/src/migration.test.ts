import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RESERVED_PRODUCT_NAMES } from "@opendesignai/contracts";
import { expect, it } from "vitest";
import migration from "../../../registry/migration.json" with { type: "json" };

const motionSource = fileURLToPath(new URL("../../../.cache/openmotion/", import.meta.url));
const entrypoint = "src/entrypoints/api.ts";
const catalog = "src/routes/catalog.ts";
const apiPaths = /(?:["'`]\^?\/api\/|\^\\\/api\\\/)([\w.-]+)(?=[/"'`?(]|\\\/|\$)/g;
const catalogPaths =
  /(?:["'`]\$\{base\}\/|\bapp\.(?:get|post|put|patch|delete|options|all)\(\s*["'`]\/)([\w.-]+)(?=[/"'`?])/g;

function findMissingSegments(sourceRoot: string): string[] {
  const files = globSync(
    [
      entrypoint,
      "src/auth/routes.ts",
      "src/auth/desktop-handoff.ts",
      "src/mcp/http-transport.ts",
      "src/routes/**/*.ts",
      "src/studio/**/*.ts",
      "shared/**/*.ts",
    ],
    {
      cwd: sourceRoot,
      exclude: ["**/*.test.ts", "**/*.spec.ts", "**/fixtures/**", "shared/integration.ts"],
    },
  ).toSorted();
  const missing = new Map<string, string>();
  const { legacyApiSegments, product } = migration;
  for (const file of files) {
    const source = readFileSync(resolve(sourceRoot, file), "utf8");
    const paths = [...source.matchAll(apiPaths)];
    if (file === catalog) paths.push(...source.matchAll(catalogPaths));
    for (const match of paths) {
      const [, segment] = match;
      if (
        !segment ||
        segment === product ||
        legacyApiSegments.includes(segment) ||
        missing.has(segment)
      )
        continue;
      const line = source.slice(0, match.index).split("\n").length;
      missing.set(segment, `/api/${segment} at ${file}:${line}`);
    }
  }
  return [...missing.values()];
}

function scanFixture(file: string, source: string): string[] {
  const directory = mkdtempSync(join(tmpdir(), "od-motion-migration-"));
  try {
    const path = join(directory, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `\n${source}\n`);
    return findMissingSegments(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("uses unique API segments and preserves the contract's reserved product names", () => {
  const { legacyApiSegments, product } = migration;
  expect(legacyApiSegments).not.toContain(product);
  expect(new Set(legacyApiSegments).size).toBe(legacyApiSegments.length);
  expect(legacyApiSegments.filter((segment) => !/^[a-z][a-z0-9.-]*$/.test(segment))).toEqual([]);
  expect(legacyApiSegments.filter((segment) => RESERVED_PRODUCT_NAMES.has(segment))).toEqual([
    "assets",
  ]);
});

it("accepts the Motion product segment without a legacy entry", () => {
  expect(scanFixture(entrypoint, 'app.get("/api/motion/health", handler);')).toEqual([]);
});

it.each([
  ["shared/routes/example.ts", 'export const route = "/api/new-shared/route";', "new-shared"],
  ["src/auth/desktop-handoff.ts", 'app.post("/api/new-handoff", handler);', "new-handoff"],
  [entrypoint, String.raw`const route = /^\/api\/new-group(?:\/|$)/;`, "new-group"],
  [entrypoint, 'const route = new RegExp("^/api/new-regexp/");', "new-regexp"],
  [catalog, 'app.get("/new-catalog", handler);', "new-catalog"],
  [catalog, "app.get(`${base}/new-template`, handler);", "new-template"],
])("reports an unlisted API segment in %s from %s", (file, source, segment) => {
  expect(scanFixture(file, source)).toEqual([`/api/${segment} at ${file}:2`]);
});

it.skipIf(!existsSync(motionSource))(
  "covers the pinned Motion server's legacy API segments",
  () => {
    const entry = readFileSync(resolve(motionSource, entrypoint), "utf8");
    const apiMounts = [...entry.matchAll(/\.route\(\s*["']\/api\/?["']\s*,\s*(\w+)/g)];
    expect(apiMounts.map(([, router]) => router)).toEqual(["createCatalogRoutes"]);

    expect(findMissingSegments(motionSource)).toEqual([]);
  },
);
