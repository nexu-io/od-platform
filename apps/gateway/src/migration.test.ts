import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RESERVED_PRODUCT_NAMES } from "@opendesignai/contracts";
import { expect, it } from "vitest";
import migration from "./migration.json" with { type: "json" };

const motionSource = fileURLToPath(new URL("../../../.cache/openmotion/", import.meta.url));
const catalog = "src/routes/catalog.ts";

it("uses unique API segments and preserves the contract's reserved product names", () => {
  const { legacyApiSegments, product } = migration;
  expect(legacyApiSegments).not.toContain(product);
  expect(new Set(legacyApiSegments).size).toBe(legacyApiSegments.length);
  expect(legacyApiSegments.filter((segment) => !/^[a-z][a-z0-9.-]*$/.test(segment))).toEqual([]);
  expect(legacyApiSegments.filter((segment) => RESERVED_PRODUCT_NAMES.has(segment))).toEqual([
    "assets",
  ]);
});

it.skipIf(!existsSync(motionSource))(
  "covers the pinned Motion server's legacy API segments",
  () => {
    const entrypoint = "src/entrypoints/api.ts";
    const entry = readFileSync(resolve(motionSource, entrypoint), "utf8");
    const apiMounts = [...entry.matchAll(/\.route\(\s*["']\/api\/?["']\s*,\s*(\w+)/g)];
    expect(apiMounts.map(([, router]) => router)).toEqual(["createCatalogRoutes"]);

    const files = globSync(
      [
        entrypoint,
        "src/auth/routes.ts",
        "src/mcp/http-transport.ts",
        "src/routes/**/*.ts",
        "src/studio/**/*.ts",
      ],
      { cwd: motionSource, exclude: ["**/*.test.ts", "**/*.spec.ts", "**/fixtures/**"] },
    ).toSorted();
    const missing = new Map<string, string>();
    for (const file of files) {
      const text = readFileSync(resolve(motionSource, file), "utf8");
      const source = file === catalog ? text.replaceAll("${base}/", "/api/") : text;
      const paths = /(?:["'`]\/api\/|\^\\\/api\\\/)([\w.-]+)(?=[/"'`?]|\\\/|\$)/g;
      for (const match of source.matchAll(paths)) {
        const [, segment] = match;
        if (!segment || migration.legacyApiSegments.includes(segment) || missing.has(segment))
          continue;
        const line = source.slice(0, match.index).split("\n").length;
        missing.set(segment, `/api/${segment} at ${file}:${line}`);
      }
    }
    expect([...missing.values()]).toEqual([]);
  },
);
