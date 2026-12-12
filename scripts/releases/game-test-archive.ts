import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { readMotionRelease } from "../../apps/gateway/src/motion-metadata.ts";
import { readJson } from "../../apps/gateway/src/motion-store.ts";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { TEST_APP_ARCHIVE_PREFIX } from "../../registry/motion-delivery.ts";
import { hasStagingPublisherSession as hasTemporaryPublisherSession } from "../lib/env.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { assertPublicTree } from "../lib/public-tree.ts";
import { verifyReleaseAttestation } from "../lib/release-attestation.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import { gameFixtures } from "./game-test-graphs.ts";

const execute = promisify(execFile);
const account = "186593931982";
const aws = ["--region", "us-east-1", "--no-cli-pager"];

async function checkPublisher() {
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
  if (
    !stdout
      .trim()
      .startsWith(`arn:aws:sts::${account}:assumed-role/refly-test-od-game-artifact-publisher/`)
  )
    throw new Error("Expected the dedicated Test Game artifact publisher");
}

async function publish(key: string, path: string, sha: string) {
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
      throw new Error("Test Game archive write failed", { cause: error });
  }
  using scratch = tempDirectory("od-game-test-archive-");
  const copy = join(scratch.path, "object");
  await execute("aws", [...aws, "s3api", "get-object", ...target, copy]);
  if (fileSha256(copy) !== sha) throw new Error(`Test Game archive digest mismatch: ${key}`);
}

const [root, source] = process.argv.slice(2);
if (!root || !source || !/^[a-f0-9]{40}$/.test(source))
  throw new Error("Expected the Test Game build directory and reviewed platform builder SHA");

assertPublicTree(root);
if ((await readdir(root)).length !== gameFixtures.length)
  throw new Error("Unexpected Test Game build contents");
const checked = [];
for (const { label, graph, descriptor } of gameFixtures) {
  const dir = join(root, label);
  const metadata = join(dir, "release.json");
  const release = readMotionRelease(await readJson(metadata), GAME_PRODUCT);
  const file = join(dir, "files", "App.js");
  const hash = release.files["App.js"];
  if (
    release.version !== graph ||
    fileSha256(metadata) !== descriptor ||
    (await readdir(dir)).length !== 2 ||
    (await readdir(join(dir, "files"))).length !== 1 ||
    !hash ||
    fileSha256(file) !== hash
  )
    throw new Error(`Unexpected Test Game fixture: ${label}`);
  await verifyReleaseAttestation(dir, GAME_PRODUCT, "test", release, source);
  checked.push({ graph, file, hash, metadata, descriptor });
}

await checkPublisher();
for (const { graph, file, hash, metadata, descriptor } of checked) {
  const prefix = `${TEST_APP_ARCHIVE_PREFIX}${GAME_PRODUCT}/${graph}/`;
  await publish(prefix + "files/App.js", file, hash);
  await publish(prefix + "release.json", metadata, descriptor);
  console.log(`Verified Test Game graph ${graph} descriptor ${descriptor} App.js ${hash}`);
}
