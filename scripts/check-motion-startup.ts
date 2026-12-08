import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { readMotionRelease } from "../apps/gateway/src/motion-metadata.ts";
import { readJson } from "../apps/gateway/src/motion-store.ts";

const [artifact] = process.argv.slice(2);
if (!artifact) throw new Error("Specify the pinned Motion artifact directory");
const release = readMotionRelease(await readJson(join(artifact, "release.json")));
const { default: mount, explore, editor } = release.routes;
const exploreView = explore.preload.find((file) => /(?:^|\/)ExploreStudios-[\w-]+\.js$/.test(file));
const editorView = editor.preload.find((file) => /(?:^|\/)MotionStudioHost-[\w-]+\.js$/.test(file));
if (
  !exploreView ||
  !editorView ||
  mount.modules.includes(exploreView) ||
  mount.modules.includes(editorView) ||
  editor.modules.includes(exploreView) ||
  explore.modules.includes(editorView)
) {
  throw new Error(
    "Motion must keep the Explore and Editor views out of each other's startup graphs",
  );
}

const maxExploreModules = 100;
const maxExploreGzipBytes = 640_843;
let gzipBytes = 0;
for (const file of explore.modules) {
  gzipBytes += gzipSync(await readFile(join(artifact, "files", file)), { level: 9 }).length;
}
console.log(`Motion Explore startup has ${explore.modules.length} modules and ${gzipBytes} B gzip`);
if (explore.modules.length > maxExploreModules || gzipBytes > maxExploreGzipBytes) {
  throw new Error(
    `Motion Explore startup budget is ${maxExploreModules} modules and ${maxExploreGzipBytes} B gzip`,
  );
}
