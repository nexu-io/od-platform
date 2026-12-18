import { createHash } from "node:crypto";
import { cp, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isReleaseVersion } from "../../registry/motion-delivery.ts";
import { artifactFiles, buildMotionArtifact } from "../lib/motion-artifact.ts";
import { assertPublicTree } from "../lib/public-tree.ts";

async function bindsRevision(product: string, revision: string) {
  for (const file of Object.keys(await artifactFiles(product))) {
    if (
      /\.[cm]?js$/u.test(file) &&
      (await readFile(join(product, file), "utf8")).includes(revision)
    )
      return true;
  }
  return false;
}

export async function designFrame(root: string, product: string) {
  const { revision } = JSON.parse(await readFile(join(product, "frame-release.json"), "utf8"));
  if (!isReleaseVersion(revision) || !(await bindsRevision(product, revision)))
    throw new Error("Design module must bind its frame revision");
  const directory = join(root, "frames", revision);
  const files = await artifactFiles(directory);
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const hash = createHash("sha256");
  for (const [file, sha] of Object.entries(files))
    hash.update(file).update("\0").update(sha).update("\0");
  if (
    !files["index.html"] ||
    entries.filter((entry) => entry.isFile()).length !== Object.keys(files).length ||
    hash.digest("hex") !== revision
  )
    throw new Error("Invalid Design frame inventory");
  return { directory, revision, files };
}

export async function packDesign(root: string, target: string, source: string) {
  assertPublicTree(root);
  const product = join(root, "product");
  const { directory, revision } = await designFrame(root, product);
  const version = await buildMotionArtifact(product, target, source, "design");
  await cp(directory, join(target, "frames", revision), { recursive: true });
  return version;
}
