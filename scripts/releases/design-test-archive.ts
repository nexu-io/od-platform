import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { readMotionRelease } from "../../apps/gateway/src/motion-metadata.ts";
import { readJson } from "../../apps/gateway/src/motion-store.ts";
import { artifactFiles } from "../lib/motion-artifact.ts";
import { assertPublicTree } from "../lib/public-tree.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import { stagingMetadataMatches } from "../../registry/staging-release.ts";

const execute = promisify(execFile);
const [bucket, directory, candidateSource, fallbackSource] = process.argv.slice(2);
if (
  !bucket ||
  !/^refly-test-od-gateway-assets-[0-9]{12}$/u.test(bucket) ||
  !directory ||
  !candidateSource ||
  !fallbackSource ||
  !/^[a-f0-9]{40}$/u.test(candidateSource) ||
  !/^[a-f0-9]{40}$/u.test(fallbackSource)
)
  throw new Error("Expected the fixed Test archive bucket and checked Design graph directory");
const args = ["--no-cli-pager", "--region", "us-east-1", "s3api"];

async function publish(key: string, file: string, sha: string) {
  try {
    await execute("aws", [
      ...args,
      "put-object",
      "--bucket",
      bucket!,
      "--key",
      key,
      "--if-none-match",
      "*",
      "--body",
      file,
    ]);
  } catch (error) {
    if (!(
      error instanceof Error &&
      "stderr" in error &&
      typeof error.stderr === "string" &&
      /\(PreconditionFailed\).*PutObject/u.test(error.stderr)
    ))
      throw new Error("Design archive write failed", { cause: error });
  }
  using scratch = tempDirectory("od-design-test-archive-");
  const copy = join(scratch.path, "object");
  await execute("aws", [...args, "get-object", "--bucket", bucket!, "--key", key, copy]);
  if (fileSha256(copy) !== sha) throw new Error("Design archive digest mismatch");
}

for (const name of ["candidate", "fallback"]) {
  const path = join(directory, name);
  assertPublicTree(path);
  const metadata = join(path, "release.json");
  const document = await readJson(metadata);
  if (!stagingMetadataMatches(document, false)) throw new Error("Unexpected staging metadata");
  const release = readMotionRelease(document, "design");
  if (release.source !== (name === "candidate" ? candidateSource : fallbackSource)) {
    throw new Error("Design graph source differs from the reviewed build receipt");
  }
  const files = await artifactFiles(join(path, "files"));
  if (
    Object.keys(files).length !== Object.keys(release.files).length ||
    Object.entries(files).some(([file, hash]) => hash !== release.files[file])
  )
    throw new Error("Design release inventory mismatch");
  const prefix = "app-releases/test/design/" + release.version + "/";
  for (const [file, hash] of Object.entries(files))
    await publish(prefix + "files/" + file, join(path, "files", file), hash);
  await publish(prefix + "release.json", metadata, fileSha256(metadata));
  console.log(name + " " + release.version);
}
