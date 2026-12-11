import { readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { isRecord, isReleaseVersion, MOTION_PRODUCT } from "../../registry/motion-delivery.ts";
import {
  STAGING_APP_ARCHIVE_PREFIX,
  STAGING_ENV,
  STAGING_ARCHIVE_BUCKET,
  STAGING_REGION,
  STAGING_GAME_ARTIFACT_PUBLISHER,
  STAGING_SHELL_PUBLISHER,
} from "../../registry/staging-release.ts";
import { RELEASE_DIGEST } from "../../registry/release.ts";
import { assetArchiveBucket, assetArchiveRegion } from "../lib/env.ts";
import { fileSha256, shellAssetHashes } from "../lib/gateway-inventory.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import { assertStagingRole } from "./staging-aws.ts";
import { checkedStagingGraph, readStagingHost } from "./staging-graphs.ts";

const exec = promisify(execFile);
const aws = [
  "--no-cli-pager",
  "--region",
  STAGING_REGION,
  "--cli-connect-timeout",
  "5",
  "--cli-read-timeout",
  "30",
  "s3api",
];
const target = ["--bucket", STAGING_ARCHIVE_BUCKET];

async function upload(key: string, file: string, sha256: string, contentType?: string) {
  try {
    await exec("aws", [
      ...aws,
      "put-object",
      ...target,
      "--if-none-match",
      "*",
      "--key",
      key,
      "--body",
      file,
      ...(contentType ? ["--content-type", contentType] : []),
    ]);
  } catch (error) {
    if (!(
      error instanceof Error &&
      "stderr" in error &&
      typeof error.stderr === "string" &&
      /\(PreconditionFailed\).*PutObject/.test(error.stderr)
    ))
      throw error;
  }
  using temp = tempDirectory("od-staging-archive-");
  const downloaded = join(temp.path, "object");
  await exec("aws", [...aws, "get-object", ...target, "--key", key, downloaded]);
  if (fileSha256(downloaded) !== sha256) throw new Error(`Staging archive digest mismatch: ${key}`);
}

async function archiveFiles(dir: string, prefix: string, inventory: Record<string, string>) {
  const files = Object.entries(inventory);
  for (let start = 0; start < files.length; start += 8) {
    const results = await Promise.allSettled(
      files
        .slice(start, start + 8)
        .map(([file, hash]) => upload(prefix + file, join(dir, file), hash)),
    );
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
}

async function archiveGraph(dir: string, app: string, version: string, hostFingerprint: string) {
  const release = await checkedStagingGraph(dir, app);
  if (release.version !== version || release.hostFingerprint !== hostFingerprint)
    throw new Error("Staging graph differs from the build receipt");
  const prefix = `${STAGING_APP_ARCHIVE_PREFIX}${app}/${release.version}/`;
  await archiveFiles(join(dir, "files"), prefix + "files/", release.files);
  const metadata = join(dir, "release.json");
  await upload(prefix + "release.json", metadata, fileSha256(metadata), "application/json");
  console.log(`Verified immutable staging ${app} graph ${release.version}`);
}

async function archiveShell(dir: string, digest: string, hostFingerprint: string) {
  const host = await readStagingHost(dir);
  if (host.fingerprint !== hostFingerprint)
    throw new Error("Staging shell host differs from the build receipt");
  const inventory: unknown = JSON.parse(await readFile(join(dir, "release-manifest.json"), "utf8"));
  const assets = shellAssetHashes(join(dir, "assets"));
  if (
    !isRecord(inventory) ||
    inventory.schema !== 1 ||
    Object.hasOwn(inventory, "releaseId") ||
    !Object.keys(assets).length ||
    !isDeepStrictEqual(inventory.assets, assets)
  )
    throw new Error("Staging image assets differ from the release manifest");
  await archiveFiles(dir, "", assets);
  using temp = tempDirectory("od-staging-release-");
  const manifest = join(temp.path, "manifest.json");
  await writeFile(manifest, JSON.stringify({ ...inventory, releaseId: digest }) + "\n");
  await upload(
    `assets/.od-releases/${digest}/manifest.json`,
    manifest,
    fileSha256(manifest),
    "application/json",
  );
}

const [scope, root, imageFiles, digest] = process.argv.slice(2);
if (
  (scope !== "shell" && scope !== GAME_PRODUCT) ||
  !root ||
  assetArchiveBucket !== STAGING_ARCHIVE_BUCKET ||
  assetArchiveRegion !== STAGING_REGION
)
  throw new Error("Staging archive requires exact bucket, region and publisher scope");
assertStagingRole(scope === "shell" ? STAGING_SHELL_PUBLISHER : STAGING_GAME_ARTIFACT_PUBLISHER);
const receipt: unknown = JSON.parse(await readFile(join(root, "receipt.json"), "utf8"));
if (
  !isRecord(receipt) ||
  receipt.environment !== STAGING_ENV ||
  typeof receipt.image !== "string" ||
  !RELEASE_DIGEST.test(receipt.image) ||
  !isReleaseVersion(receipt.hostFingerprint) ||
  !isReleaseVersion(receipt.motion) ||
  !isReleaseVersion(receipt.gamePrevious) ||
  !isReleaseVersion(receipt.gameN) ||
  receipt.gamePrevious === receipt.gameN
)
  throw new Error("Invalid staging build receipt");
if (scope === "shell") {
  if (!imageFiles || digest !== receipt.image)
    throw new Error("Staging shell archive requires its exact immutable image digest");
  await archiveGraph(join(root, "motion"), MOTION_PRODUCT, receipt.motion, receipt.hostFingerprint);
  await archiveShell(imageFiles, digest, receipt.hostFingerprint);
} else {
  await archiveGraph(
    join(root, "game-previous"),
    GAME_PRODUCT,
    receipt.gamePrevious,
    receipt.hostFingerprint,
  );
  await archiveGraph(join(root, "game-n"), GAME_PRODUCT, receipt.gameN, receipt.hostFingerprint);
}
