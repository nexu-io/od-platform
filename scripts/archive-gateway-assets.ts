import design from "./lib/design-gateway.json" with { type: "json" };
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { isRecord } from "../registry/motion-delivery.ts";
import { RELEASE_DIGEST } from "../registry/release.ts";
import { assetArchiveBucket as bucket, assetArchiveRegion as region } from "./lib/env.ts";
import { fileSha256, shellAssetHashes } from "./lib/gateway-inventory.ts";
import { assertPublicTree } from "./lib/public-tree.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const exec = promisify(execFile);
const [imageFiles, releaseId, mode] = process.argv.slice(2);
const isolated = mode === "--fixed-design";
if (mode !== undefined && !isolated) throw new Error("Unknown archive mode");
const prefix = isolated ? `fixed-design-shell/test/${design.source}/` : "";
if (!imageFiles || !releaseId || !RELEASE_DIGEST.test(releaseId) || !bucket || !region) {
  throw new Error(
    "Expected extracted image files, an image digest, OD_ASSET_ARCHIVE_BUCKET and OD_ASSET_ARCHIVE_REGION",
  );
}

const aws = [
  "--no-cli-pager",
  "--region",
  region,
  "--cli-connect-timeout",
  "5",
  "--cli-read-timeout",
  "30",
  "s3api",
];
const target = ["--bucket", bucket];

assertPublicTree(imageFiles);

const inventory: unknown = JSON.parse(
  await readFile(join(imageFiles, "release-manifest.json"), "utf8"),
);
const assets = shellAssetHashes(join(imageFiles, "assets"));
if (
  !isRecord(inventory) ||
  inventory.schema !== 1 ||
  Object.hasOwn(inventory, "releaseId") ||
  !Object.keys(assets).length ||
  !isDeepStrictEqual(inventory.assets, assets)
) {
  throw new Error("The immutable assets do not match the release manifest");
}

async function put(key: string, file: string, sha256: string, contentType?: string) {
  const objectKey = prefix + key;
  let created = false;
  try {
    await exec("aws", [
      ...aws,
      "put-object",
      ...target,
      "--if-none-match",
      "*",
      "--key",
      objectKey,
      "--body",
      file,
      ...(contentType ? ["--content-type", contentType] : []),
    ]);
    if (!isolated) return true;
    created = true;
  } catch (error) {
    if (!(
      error instanceof Error &&
      "stderr" in error &&
      typeof error.stderr === "string" &&
      /\(PreconditionFailed\).*PutObject/.test(error.stderr)
    ))
      throw error;
  }
  using existing = tempDirectory("od-gateway-archive-");
  const downloaded = join(existing.path, "object");
  await exec("aws", [...aws, "get-object", ...target, "--key", objectKey, downloaded]);
  const actual = fileSha256(downloaded);
  if (actual !== sha256) {
    throw new Error(`Archive digest mismatch for ${key}: expected ${sha256}, got ${actual}`);
  }
  return created;
}

const entries = Object.entries(assets);
let uploaded = 0;
for (let start = 0; start < entries.length; start += 8) {
  const results = await Promise.allSettled(
    entries.slice(start, start + 8).map(([key, sha256]) => put(key, join(imageFiles, key), sha256)),
  );
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
    if (result.value) uploaded += 1;
  }
}

using staging = tempDirectory("od-gateway-release-");
const manifest = join(staging.path, "release-manifest.json");
await writeFile(manifest, JSON.stringify({ ...inventory, releaseId }) + "\n");
await put(
  `assets/.od-releases/${releaseId}/manifest.json`,
  manifest,
  fileSha256(manifest),
  "application/json",
);
console.log(
  `Gateway archive complete for ${releaseId}: ${uploaded} assets written, ${entries.length - uploaded} already present and verified`,
);
