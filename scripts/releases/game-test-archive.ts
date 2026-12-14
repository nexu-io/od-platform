import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { readMotionRelease } from "../../apps/gateway/src/motion-metadata.ts";
import { readJson } from "../../apps/gateway/src/motion-store.ts";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import { TEST_APP_ARCHIVE_PREFIX } from "../../registry/motion-delivery.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { assertPublicTree } from "../lib/public-tree.ts";
import { verifyReleaseAttestation } from "../lib/release-attestation.ts";
import { gameFixtures } from "./game-test-graphs.ts";
import testApps from "../../registry/test-app-builds.json" with { type: "json" };
import { checkTestPublisher, publishTestObject } from "./test-archive.ts";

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

await checkTestPublisher(testApps.game.publisher);
for (const { graph, file, hash, metadata, descriptor } of checked) {
  const prefix = `${TEST_APP_ARCHIVE_PREFIX}${GAME_PRODUCT}/${graph}/`;
  await publishTestObject(prefix + "files/App.js", file, hash);
  await publishTestObject(prefix + "release.json", metadata, descriptor);
  console.log(`Verified Test Game graph ${graph} descriptor ${descriptor} App.js ${hash}`);
}
