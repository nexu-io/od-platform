import { constants, copyFileSync, cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readMotionHost } from "../apps/gateway/src/motion-metadata.ts";
import pin from "../compose/motion-pin.json" with { type: "json" };
import { MOTION_PACKAGE, SHARED_BUILD_FILE } from "../registry/motion-delivery.ts";
import { fileSha256, shellAssetHashes } from "./lib/gateway-inventory.ts";
import { assertPublicTree } from "./lib/public-tree.ts";

const [shell, previous, output] = process.argv.slice(2);
if (!shell || Boolean(previous) !== Boolean(output))
  throw new Error(
    "Expected an extracted Design shell and optionally a previous shell and new output",
  );

assertPublicTree(shell);
const host = readMotionHost(JSON.parse(readFileSync(join(shell, SHARED_BUILD_FILE), "utf8")));
const inventory = JSON.parse(readFileSync(join(shell, "release-manifest.json"), "utf8"));
const assets = shellAssetHashes(join(shell, "assets"));
if (
  inventory.schema !== 1 ||
  inventory.products?.[MOTION_PACKAGE]?.source !== pin.commit ||
  !isDeepStrictEqual(inventory.assets, assets) ||
  !Object.entries(host.files).every(([url, hash]) => assets[url.slice(1)] === hash)
)
  throw new Error("Design host, shell assets or bundled Motion do not match the inventory");

if (previous && output) {
  assertPublicTree(previous);
  if (existsSync(output)) throw new Error("Use a new rollback shell directory");
  cpSync(previous, output, { recursive: true, force: false, errorOnExist: true });
  for (const [name, hash] of Object.entries(assets)) {
    const file = join(output, name);
    if (!existsSync(file)) copyFileSync(join(shell, name), file, constants.COPYFILE_EXCL);
    if (fileSha256(file) !== hash) throw new Error("Conflicting rollback asset: " + name);
  }
}
console.log("Verified Design host", host.fingerprint, "and", Object.keys(assets).length, "assets");
