import { execFile } from "node:child_process";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { hasStagingPublisherSession as hasTemporaryPublisherSession } from "../lib/env.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import type { MotionRelease } from "../../apps/gateway/src/motion-metadata.ts";
import { archiveFiles } from "../lib/archive-files.ts";
import { validateTestBuild } from "../lib/motion-artifact.ts";
import { releaseDirectory } from "../../apps/gateway/src/motion-store.ts";
import { TEST_APP_ARCHIVE_PREFIX } from "../../registry/motion-delivery.ts";
import testApps from "../../registry/test-app-builds.json" with { type: "json" };
import { gameFixtures } from "./game-test-graphs.ts";

const execute = promisify(execFile);
const account = "186593931982";
const aws = [
  "--region",
  "us-east-1",
  "--no-cli-pager",
  "--cli-connect-timeout",
  "5",
  "--cli-read-timeout",
  "30",
];

export async function checkTestPublisher(role: string) {
  if (!hasTemporaryPublisherSession()) throw new Error("Expected a temporary publisher session");
  const { stdout } = await execute("aws", [
    ...aws,
    "sts",
    "get-caller-identity",
    "--query",
    "Arn",
    "--output",
    "text",
  ]);
  if (!stdout.trim().startsWith(`arn:aws:sts::${account}:assumed-role/${role}/`))
    throw new Error(`Expected the dedicated Test publisher for ${role}`);
}

export async function publishTestObject(key: string, path: string, sha: string) {
  const target = [
    "--expected-bucket-owner",
    account,
    "--bucket",
    "refly-test-od-gateway-assets-" + account,
    "--key",
    key,
  ];
  try {
    await execute("aws", [
      ...aws,
      "s3api",
      "put-object",
      ...target,
      "--if-none-match",
      "*",
      "--checksum-sha256",
      Buffer.from(sha, "hex").toString("base64"),
      "--body",
      path,
    ]);
  } catch (error) {
    if (!(
      error instanceof Error &&
      "stderr" in error &&
      typeof error.stderr === "string" &&
      /\(PreconditionFailed\).*PutObject/.test(error.stderr)
    ))
      throw new Error("Test App archive write failed", { cause: error });
  }
  using scratch = tempDirectory("od-app-test-archive-");
  const copy = join(scratch.path, "object");
  await execute("aws", [...aws, "s3api", "get-object", ...target, copy]);
  if (fileSha256(copy) !== sha) throw new Error(`Test App archive digest mismatch: ${key}`);
}

const apps = new Map(Object.entries(testApps));
const pointerTable = "refly-test-od-release-pointers";

export async function checkTestPointerPublisher(
  app: string,
  environment: string,
  table: string,
  region: string,
) {
  if (!apps.has(app)) return;
  if (environment !== "test" || table !== pointerTable || region !== "us-east-1")
    throw new Error("Expected the fixed Test pointer table and region");
  await checkTestPublisher(pointerTable + "-publisher");
}

function receipt(root: string, release: MotionRelease) {
  return join(root, "test-" + release.version + ".sha256");
}

function descriptor(root: string, release: MotionRelease) {
  return join(releaseDirectory(root, release.version), "release.json");
}

export async function checkArchiveReceipt(root: string, release: MotionRelease) {
  if (
    !apps.has(release.manifest.name) ||
    gameFixtures.some(({ graph }) => graph === release.version)
  )
    return;
  if ((await readFile(receipt(root, release), "utf8")) !== fileSha256(descriptor(root, release)))
    throw new Error("Invalid Test App archive receipt");
}

export async function archiveTestApp(root: string, release: MotionRelease) {
  const {
    version,
    manifest: { name },
  } = release;
  const policy = apps.get(name);
  if (!policy || gameFixtures.some(({ graph }) => graph === version))
    throw new Error("Expected a registered Test App build");
  const directory = releaseDirectory(root, version);
  const metadata = descriptor(root, release);
  validateTestBuild(release, (await stat(metadata)).size);
  const hash = fileSha256(metadata);
  await checkTestPublisher(policy.publisher);
  const prefix = `${TEST_APP_ARCHIVE_PREFIX}${name}/${version}/`;
  await archiveFiles(join(directory, "files"), prefix + "files/", release.files, publishTestObject);
  await publishTestObject(prefix + "release.json", metadata, hash);
  await writeFile(receipt(root, release), hash);
}
