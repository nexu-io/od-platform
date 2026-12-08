import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { HASHED_ASSET } from "../../registry/shell-assets.ts";
import { assertPublicTree } from "./public-tree.ts";

export function fileSha256(path: string | URL): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function shellAssetHashes(assets: string): Record<string, string> {
  assertPublicTree(assets);
  return Object.fromEntries(
    readdirSync(assets, { withFileTypes: true })
      .filter((file) => file.isFile() && HASHED_ASSET.test(`/assets/${file.name}`))
      .map(({ name }) => name)
      .toSorted()
      .map((name) => [`assets/${name}`, fileSha256(join(assets, name))]),
  );
}
