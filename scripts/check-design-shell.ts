import { execFileSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { digest as sha256, readMotionHost } from "../apps/gateway/src/motion-metadata.ts";
import pin from "../compose/motion-pin.json" with { type: "json" };
import { MOTION_PACKAGE, SHARED_BUILD_FILE } from "../registry/motion-delivery.ts";
import { fileSha256, shellAssetHashes } from "./lib/gateway-inventory.ts";
import { assertPublicTree } from "./lib/public-tree.ts";

const previousDigest = "sha256:22967222cb664ea20daaa0194ed789fddd482010408b569dba4cdfb80cd3d98d";
const previousImage = "ghcr.io/nexu-io/od-platform-gateway@" + previousDigest;

function checkShell(shell: string) {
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
  console.log(
    "Verified Design host",
    host.fingerprint,
    "and",
    Object.keys(assets).length,
    "assets",
  );
  return assets;
}

function verifiedArchive(
  work: string,
  signed: string,
  builder: string,
  run: string,
  digest: string,
) {
  const expected = join(work, "expected");
  mkdirSync(expected);
  function snapshot(name: string) {
    const original = join(signed, name);
    if (!lstatSync(original).isFile()) throw new Error("Expected a regular file: " + name);
    const bytes = readFileSync(original);
    const copy = join(work, name);
    writeFileSync(copy, bytes, { flag: "wx" });
    return { original, copy, bytes };
  }
  const receipt = snapshot("test-only.json");
  const host = snapshot("image.txt");
  const archive = snapshot("shell.tar");
  execFileSync(
    "bash",
    [
      "--norc",
      "-euo",
      "pipefail",
      "-c",
      `source ./design-gateway.sh
    source ./verify-attestation.sh
    SOURCE=$design_source
    REVIEW_ID=$(jq -er .reviewId "$4/test-only.json")
    GITHUB_REF=refs/heads/feat/design-gateway
    BUILDER=$1
    GITHUB_SHA=$1
    verify_design_subjects "$2" "$3" "$4" "$5"
    verify_attestation "oci://$6" gateway-release 24b764c983782d86e88ee917c2e1c54438e94c27`,
      "verify-rollback",
      builder,
      digest,
      run,
      work,
      expected,
      previousImage,
    ],
    { cwd: join(import.meta.dirname, "lib") },
  );
  for (const { original, copy, bytes } of [receipt, host, archive]) {
    if (!bytes.equals(readFileSync(copy)) || !bytes.equals(readFileSync(original)))
      throw new Error("Subject changed during verification");
  }
  const { shellSha256 } = JSON.parse(receipt.bytes.toString("utf8"));
  if (sha256(archive.bytes) !== shellSha256) throw new Error("Signed archive hash mismatch");
  return archive.bytes;
}

function docker(...args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

function extractPrevious(target: string) {
  const image = JSON.parse(docker("image", "inspect", previousImage, "--format", "{{json .}}"));
  if (!Array.isArray(image.RepoDigests) || !image.RepoDigests.includes(previousImage))
    throw new Error("Unexpected previous image digest");
  const container = docker("create", "--network", "none", "--pull=never", previousImage);
  try {
    const source = docker(
      "container",
      "inspect",
      container,
      "--format",
      "{{.Image}} {{.Config.Image}}",
    );
    if (source !== image.Id + " " + previousImage)
      throw new Error("Unexpected previous container source");
    docker("cp", container + ":/app/shell", target);
  } finally {
    docker("rm", container);
  }
  assertPublicTree(target);
  for (const name of ["index.html", ".od-startup.json", SHARED_BUILD_FILE])
    if (!lstatSync(join(target, name)).isFile()) throw new Error("Incomplete previous shell");
}

function rollback(
  builder: string,
  run: string,
  digest: string,
  signed: string,
  previous: string,
  output: string,
) {
  if (previous !== previousDigest) throw new Error("Unexpected rollback digest");
  if (existsSync(output)) throw new Error("Use a new rollback shell directory");
  const work = mkdtempSync(join(dirname(resolve(output)), ".rollback-"));
  try {
    const archive = verifiedArchive(work, signed, builder, run, digest);
    const shell = join(work, "shell");
    mkdirSync(shell);
    execFileSync("tar", ["-C", shell, "-xf", "-"], { input: archive });
    const assets = checkShell(shell);
    const restored = join(work, "restored");
    extractPrevious(restored);
    for (const [name, hash] of Object.entries(assets)) {
      const file = join(restored, name);
      if (!existsSync(file)) copyFileSync(join(shell, name), file, constants.COPYFILE_EXCL);
      if (fileSha256(file) !== hash) throw new Error("Conflicting rollback asset: " + name);
    }
    renameSync(restored, output);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const [mode, ...args] = process.argv.slice(2);
if (mode === "--rollback" && args.length === 6) rollback(...(args as Parameters<typeof rollback>));
else if (mode && mode !== "--rollback" && !args.length) checkShell(mode);
else
  throw new Error(
    "Expected SHELL or --rollback BUILDER RUN.ATTEMPT DIGEST SIGNED PREVIOUS_DIGEST OUTPUT",
  );
