import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { MOTION_PRODUCT } from "../../registry/motion-delivery.ts";
import {
  STAGING_APP_ARCHIVE_PREFIX,
  STAGING_ARCHIVE_BUCKET,
  STAGING_REGION,
  STAGING_GAME_ARTIFACT_PUBLISHER,
  STAGING_SHELL_PUBLISHER,
} from "../../registry/staging-release.ts";
import { RELEASE_DIGEST } from "../../registry/release.ts";
import { assetArchiveBucket, assetArchiveRegion } from "../lib/env.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import { assertStagingRole } from "./staging-aws.ts";
import { checkedStagingGraph } from "./staging-graphs.ts";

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

async function upload(key: string, file: string, sha256: string) {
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

async function archiveGraph(dir: string, app: string) {
  const release = await checkedStagingGraph(dir, app);
  const prefix = `${STAGING_APP_ARCHIVE_PREFIX}${app}/${release.version}/`;
  const files = Object.entries(release.files);
  for (let start = 0; start < files.length; start += 8) {
    const results = await Promise.allSettled(
      files
        .slice(start, start + 8)
        .map(([file, hash]) => upload(prefix + "files/" + file, join(dir, "files", file), hash)),
    );
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
  const metadata = join(dir, "release.json");
  await upload(prefix + "release.json", metadata, fileSha256(metadata));
  console.log(`Verified immutable staging ${app} graph ${release.version}`);
}

const [scope, root, imageFiles, digest] = process.argv.slice(2);
if (
  (scope !== "shell" && scope !== GAME_PRODUCT) ||
  !root ||
  assetArchiveBucket !== STAGING_ARCHIVE_BUCKET ||
  assetArchiveRegion !== STAGING_REGION
)
  throw new Error("Staging archive requires exact bucket, region and publisher scope");
if (scope === "shell") {
  if (!imageFiles || !digest || !RELEASE_DIGEST.test(digest))
    throw new Error("Staging shell archive requires an immutable image digest");
  assertStagingRole(STAGING_SHELL_PUBLISHER);
  await archiveGraph(join(root, "motion"), MOTION_PRODUCT);
  await exec(process.execPath, [
    join(import.meta.dirname, "../archive-gateway-assets.ts"),
    imageFiles,
    digest,
  ]);
} else {
  assertStagingRole(STAGING_GAME_ARTIFACT_PUBLISHER);
  await archiveGraph(join(root, "game-previous"), GAME_PRODUCT);
  await archiveGraph(join(root, "game-n"), GAME_PRODUCT);
}
