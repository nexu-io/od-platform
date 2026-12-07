import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HASHED_ASSET, RETAINED_ASSETS } from "../registry/shell-assets.ts";

const [dist, history] = process.argv.slice(2);
if (!dist || !history) throw new Error("Usage: retain-shell-assets.ts <dist> <asset-history>");

const retained = join(dist, RETAINED_ASSETS, "assets");
mkdirSync(retained, { recursive: true });
for (const version of readdirSync(history, { withFileTypes: true })) {
  if (!version.isDirectory()) continue;
  const versionDir = join(history, version.name);
  for (const asset of readdirSync(versionDir, { withFileTypes: true })) {
    if (!asset.isFile() || !HASHED_ASSET.test(`/assets/${asset.name}`)) continue;
    const source = join(versionDir, asset.name);
    const current = join(dist, "assets", asset.name);
    const target = join(retained, asset.name);
    const existing = existsSync(current) ? current : target;
    if (!existsSync(existing)) copyFileSync(source, target);
    else if (!readFileSync(existing).equals(readFileSync(source))) {
      throw new Error(`Hashed shell asset differs across builds: ${asset.name}`);
    }
  }
}
