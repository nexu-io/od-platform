import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HASHED_ASSET } from "../../registry/shell-assets.ts";
import { isReleaseFile } from "../../registry/motion-delivery.ts";
import { shellAssetHashes } from "./gateway-inventory.ts";
import { artifactFiles } from "./motion-artifact.ts";
import { assertPublicTree } from "./public-tree.ts";
import { tempDirectory } from "./temp-directory.ts";

function file(root: string, path: string) {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, "fixture");
}

function script(name: string, args: string[], env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [`scripts/${name}.ts`, ...args], {
    encoding: "utf8",
    ...(env && { env }),
  });
}

it.each(["bundle-12345678.js.map", "bundle-12345678.css.MAP"])(
  "excludes %s from the public asset name sets",
  (name) => {
    expect(HASHED_ASSET.test(`/assets/${name}`)).toBe(false);
    expect(isReleaseFile(`assets/${name}`)).toBe(false);
    expect(HASHED_ASSET.test("/assets/bundle-12345678.js")).toBe(true);
    expect(isReleaseFile("assets/bundle-12345678.js")).toBe(true);
  },
);

it.each([
  "assets/bundle-12345678.js.map",
  "public/nested/styles.css.MAP",
  ".vite/internal.map",
  ".od-retained-assets/assets/old.js.map",
])("refuses inventory generation with %s anywhere in the public tree", (map) => {
  using temp = tempDirectory("od-public-inventory-");
  const shell = join(temp.path, "shell");
  const target = join(temp.path, "release-manifest.json");
  file(shell, "index.html");
  file(shell, "assets/bundle-12345678.js");
  file(shell, map);
  const result = script("build-gateway-inventory", [shell, target]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Source map in public artifact");
  expect(existsSync(target)).toBe(false);
});

it("refuses archive upload even if the manifest omits an accidental map", () => {
  using temp = tempDirectory("od-public-archive-");
  file(temp.path, "assets/bundle-12345678.js");
  const assets = join(temp.path, "assets");
  writeFileSync(
    join(temp.path, "release-manifest.json"),
    JSON.stringify({ schema: 1, assets: shellAssetHashes(assets) }),
  );
  file(assets, "nested/stray.js.map");
  const result = script("archive-gateway-assets", [temp.path, `sha256:${"a".repeat(64)}`], {
    PATH: temp.path,
    OD_ASSET_ARCHIVE_BUCKET: "fixture",
    OD_ASSET_ARCHIVE_REGION: "us-east-1",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Source map in public artifact");
});

it("refuses Motion artifacts containing maps even outside the release file inventory", async () => {
  using temp = tempDirectory("od-public-motion-");
  file(temp.path, "assets/App.js");
  file(temp.path, ".vite/internal.map");
  await expect(artifactFiles(temp.path)).rejects.toThrow("Source map in public artifact");
});

it("allows the public tree when symbols are stored separately", async () => {
  using temp = tempDirectory("od-public-private-");
  const dist = join(temp.path, "dist");
  file(dist, "assets/App-12345678.js");
  file(temp.path, "private-symbols/App-12345678.js.map");
  expect(() => assertPublicTree(dist)).not.toThrow();
  expect(Object.keys(await artifactFiles(dist))).toEqual(["assets/App-12345678.js"]);
});
