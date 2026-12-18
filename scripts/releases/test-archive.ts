import { designSite } from "../../registry/design-delivery.ts";
import { designFrame } from "./design-frame.ts";
import { archiveClient } from "../lib/archive-client.ts";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import type { MotionRelease } from "../../apps/gateway/src/motion-metadata.ts";
import { archiveFiles } from "../lib/archive-files.ts";
import { validateArchiveBuild } from "../lib/motion-artifact.ts";
import { releaseDirectory } from "../../apps/gateway/src/motion-store.ts";
import { MOTION_PRODUCT, TEST_APP_ARCHIVE_PREFIX } from "../../registry/motion-delivery.ts";
import testApps from "../../registry/test-app-builds.json" with { type: "json" };
import { gameFixtures } from "./game-test-graphs.ts";

const { authorize: checkTestPublisher, object: publishTestObject } = archiveClient(
  "Test",
  "186593931982",
  "us-east-1",
  "refly-test-od-gateway-assets-186593931982",
);
export { checkTestPublisher, publishTestObject };

const apps = new Map<string, { publisher: string }>(Object.entries(testApps));
const pointerTable = "refly-test-od-release-pointers";

export async function checkTestPointerPublisher(
  app: string,
  environment: string,
  table: string,
  region: string,
  partition?: string,
) {
  if (!apps.has(app)) return;
  if (environment !== "test" || table !== pointerTable || region !== "us-east-1")
    throw new Error("Expected the fixed Test pointer table and region");
  if (app === "design") {
    const site = designSite(partition);
    if (!site) throw new Error("Missing Design partition");
    return checkTestPublisher(site.publisher);
  }
  await checkTestPublisher(
    app === MOTION_PRODUCT ? testApps.motion.pointerPublisher : pointerTable + "-publisher",
  );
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
  validateArchiveBuild(release, (await stat(metadata)).size);
  const hash = fileSha256(metadata);
  await checkTestPublisher(policy.publisher);
  const prefix = `${TEST_APP_ARCHIVE_PREFIX}${name}/${version}/`;
  if (name === "design") {
    const frame = await designFrame(directory, join(directory, "files"));
    await archiveFiles(
      frame.directory,
      prefix + "frames/" + frame.revision + "/",
      frame.files,
      publishTestObject,
    );
  }
  await archiveFiles(join(directory, "files"), prefix + "files/", release.files, publishTestObject);
  await publishTestObject(prefix + "release.json", metadata, hash);
  await writeFile(receipt(root, release), hash);
}
