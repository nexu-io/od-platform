import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { json } from "./contract-index.ts";
import { pack } from "./packed-fixture.ts";
import { sharedApiConfig, sharedPackFiles, sharedSnapshotFiles } from "./shared-api-config.ts";
import { tempDirectory } from "./temp-directory.ts";

const root = resolve(import.meta.dirname, "../..");

function fixture(path: string) {
  for (const { directory } of sharedApiConfig(root)) {
    const target = join(path, "packages", directory);
    mkdirSync(target, { recursive: true });
    cpSync(join(root, "packages", directory, "package.json"), join(target, "package.json"));
  }
  const manifestPath = join(path, "packages/contracts/package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports: Record<string, unknown>;
  };
  return {
    edit(change: (exports: Record<string, unknown>) => void) {
      change(manifest.exports);
      writeFileSync(manifestPath, json(manifest));
    },
  };
}

describe("shared package API configuration", () => {
  it("matches all existing exports exactly", () => {
    expect(sharedApiConfig(root).flatMap((pkg) => pkg.entries.map((entry) => entry.stem))).toEqual([
      "index",
      "testing",
      "rollout",
      "index",
      "react",
    ]);
  });
  it("requires an explicit configuration for a new typed entry and schema", () => {
    using temporary = tempDirectory("od-api-config-");
    const { edit } = fixture(temporary.path);
    const config = sharedApiConfig(temporary.path);
    edit((exports) => {
      exports["./runtime"] = { types: "./dist/runtime.d.ts", default: "./dist/runtime.js" };
      exports["./schema/runtime.v1.json"] = "./schema/runtime.v1.json";
    });
    expect(() => sharedApiConfig(temporary.path)).toThrow("stale or unknown key ./runtime");
    const [contracts, sdk] = config;
    expect(
      sharedApiConfig(temporary.path, [
        {
          ...contracts!,
          entries: [
            ...contracts!.entries,
            { subpath: "./runtime", stem: "runtime", sources: "src", bootstrap: true },
          ],
          schemas: [...contracts!.schemas, { path: "schema/runtime.v1.json", bootstrap: true }],
        },
        sdk!,
      ]),
    ).toHaveLength(2);
  });
  it("rejects ambiguous entry stems and schema paths", () => {
    const [contracts] = sharedApiConfig(root);
    expect(() =>
      sharedApiConfig(root, [
        {
          ...contracts!,
          entries: [...contracts!.entries, { subpath: "./index", stem: "index", sources: "src" }],
        },
      ]),
    ).toThrow("Duplicate shared API declaration stem");
    expect(() =>
      sharedApiConfig(root, [
        {
          ...contracts!,
          schemas: [{ path: "schema/../other.json" }],
        },
      ]),
    ).toThrow("Invalid shared API schema path");
  });
  it("requires every configured entry and schema file in the packed package", () => {
    const contracts = sharedApiConfig(root)[0]!;
    const runtime = {
      ...contracts,
      entries: [...contracts.entries, { subpath: "./runtime", stem: "runtime", sources: "src" }],
      schemas: [...contracts.schemas, { path: "schema/runtime.v1.json" }],
    };
    expect(sharedPackFiles(runtime)).toEqual([
      "dist/index.js",
      "dist/index.d.ts",
      "dist/testing.js",
      "dist/testing.d.ts",
      "dist/rollout.js",
      "dist/rollout.d.ts",
      "dist/runtime.js",
      "dist/runtime.d.ts",
      "schema/product-manifest.v1.json",
      "schema/feature-tree.v1.json",
      "schema/runtime.v1.json",
      "package.json",
    ]);
  });
  it("supports no-schema SDK entries but rejects missing typed entries", () => {
    const [, sdk] = sharedApiConfig(root);
    expect(sharedPackFiles(sdk!)).toEqual([
      "dist/index.js",
      "dist/index.d.ts",
      "dist/react.js",
      "dist/react.d.ts",
      "package.json",
    ]);
    expect(() => sharedPackFiles({ ...sdk!, entries: [] })).toThrow("No typed entries configured");
  });
  it.each(["dist/runtime.d.ts", "schema/runtime.v1.json"])(
    "rejects the actual packed tarball missing %s",
    (missing) => {
      using temporary = tempDirectory("od-boundary-config-");
      const [contracts] = sharedApiConfig(root);
      const files = sharedPackFiles({
        ...contracts!,
        entries: [...contracts!.entries, { subpath: "./runtime", stem: "runtime", sources: "src" }],
        schemas: [...contracts!.schemas, { path: "schema/runtime.v1.json" }],
      });
      const dir = join(temporary.path, "package");
      const destination = join(temporary.path, "tarballs");
      mkdirSync(destination);
      for (const file of files) {
        if (file === missing) continue;
        const path = join(dir, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
          path,
          file === "package.json"
            ? json({
                name: "fixture-api",
                version: "1.0.0",
                files: ["dist", "schema"],
                license: "Apache-2.0",
              })
            : "fixture",
        );
      }
      expect(() => pack({ name: "fixture-api", dir, files }, destination)).toThrow(
        `is missing ${missing}`,
      );
    },
  );
  it("derives exact snapshot inventory for the legacy and configured new entry", () => {
    const [contracts, sdk] = sharedApiConfig(root);
    expect(sharedSnapshotFiles(contracts!)).toEqual([
      "contracts-capabilities.api.d.ts",
      "contracts-rollout.api.d.ts",
      "contracts-testing.api.d.ts",
      "contracts.api.d.ts",
    ]);
    expect(sharedSnapshotFiles(sdk!)).toEqual(["shell-sdk-react.api.d.ts", "shell-sdk.api.d.ts"]);
    expect(
      sharedSnapshotFiles({
        ...contracts!,
        entries: [...contracts!.entries, { subpath: "./runtime", stem: "runtime", sources: "src" }],
      }),
    ).toContain("contracts-runtime.api.d.ts");
  });
  it("reserves the root capability snapshot stem", () => {
    const [contracts] = sharedApiConfig(root);
    expect(() =>
      sharedApiConfig(root, [
        {
          ...contracts!,
          entries: [
            ...contracts!.entries,
            { subpath: "./capabilities", stem: "capabilities", sources: "src" },
          ],
        },
      ]),
    ).toThrow("Reserved contracts capability snapshot stem");
    expect(
      sharedSnapshotFiles({
        ...contracts!,
        entries: contracts!.entries.filter((entry) => entry.subpath !== "."),
      }),
    ).toEqual(["contracts-rollout.api.d.ts", "contracts-testing.api.d.ts"]);
  });
  it("rejects missing or redirected existing exports", () => {
    using temporary = tempDirectory("od-api-config-");
    const { edit } = fixture(temporary.path);
    edit((exports) => {
      delete exports["./testing"];
    });
    expect(() => sharedApiConfig(temporary.path)).toThrow("shared API exports → ./testing");
    edit((exports) => {
      exports["./testing"] = { types: "./dist/elsewhere.d.ts", default: "./dist/testing.js" };
    });
    expect(() => sharedApiConfig(temporary.path)).toThrow("./testing → types");
  });
});
