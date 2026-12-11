import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkMotionHost,
  digest,
  readMotionHost,
  readMotionRelease,
  type MotionHostBuild,
} from "../../apps/gateway/src/motion-metadata.ts";
import { GAME_PRODUCT } from "../../registry/game-routing.ts";
import composed from "../../compose/registry.motion.json" with { type: "json" };
import fixture from "../../registry/game-fixture.json" with { type: "json" };
import { MOTION_PRODUCT, SHARED_BUILD_FILE } from "../../registry/motion-delivery.ts";
import { RELEASE_DIGEST } from "../../registry/release.ts";
import {
  STAGING_ENV,
  stagingMetadataMatches,
  STAGING_GAME_SERVICE,
  STAGING_MOTION_SERVICE,
} from "../../registry/staging-release.ts";
import { artifactFiles } from "../lib/motion-artifact.ts";
import { assertPublicTree } from "../lib/public-tree.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";

export async function checkedStagingGraph(dir: string, app: string) {
  assertPublicTree(dir);
  const metadata: unknown = JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
  if (!stagingMetadataMatches(metadata, true))
    throw new Error("Staging graph environment mismatch");
  const release = readMotionRelease(metadata, app);
  const files = await artifactFiles(join(dir, "files"));
  if (
    Object.keys(files).length !== Object.keys(release.files).length ||
    Object.entries(files).some(([file, hash]) => release.files[file] !== hash)
  )
    throw new Error("Staging graph files do not match metadata");
  return release;
}

async function finishGraph(dir: string, app: string, host: MotionHostBuild, body: object) {
  const bound = { ...body, environment: STAGING_ENV, hostFingerprint: host.fingerprint };
  const release = { ...bound, version: digest(JSON.stringify(bound)) };
  checkMotionHost(readMotionRelease(release, app), host, composed.services.product);
  await writeFile(join(dir, "release.json"), JSON.stringify(release, null, 2) + "\n", {
    flag: "wx",
  });
  return checkedStagingGraph(dir, app);
}

async function gameGraph(dir: string, host: MotionHostBuild, source: string, version: number) {
  const files = join(dir, "files");
  await mkdir(files, { recursive: true });
  await writeFile(
    join(files, "App.js"),
    `import {createElement} from "react";
import {createRoot} from "react-dom/client";
import {label} from "./version.js";
export function mount(element) {
  const root = createRoot(element);
  root.render(createElement("section", {"data-testid":"staging-game-graph"}, label));
  return {unmount() {root.unmount();}};
}
`,
  );
  await writeFile(
    join(files, "version.js"),
    `export const label = "Synthetic staging Game graph ${version}";\n`,
  );
  const route = {
    modules: ["App.js", "version.js"],
    styles: [],
    preload: ["App.js", "version.js"],
  };
  return finishGraph(dir, GAME_PRODUCT, host, {
    schema: 1,
    source,
    manifest: { ...fixture, title: "Synthetic staging Game", version: `0.0.${version}` },
    entry: "App.js",
    entryStyles: [],
    shared: {
      react: host.imports.react.version,
      "react-dom/client": host.imports["react-dom/client"].version,
    },
    routes: { default: route, explore: route, editor: route },
    files: await artifactFiles(files),
  });
}

export async function readStagingHost(shell: string) {
  assertPublicTree(shell);
  const host = readMotionHost(JSON.parse(await readFile(join(shell, SHARED_BUILD_FILE), "utf8")));
  for (const [url, hash] of Object.entries(host.files)) {
    if (fileSha256(join(shell, url.slice(1))) !== hash)
      throw new Error(`Staging host asset does not match metadata: ${url}`);
  }
  return host;
}

export async function buildStagingGraphs(
  shell: string,
  motion: string,
  out: string,
  image: string,
  source: string,
  motionSource: string,
) {
  if (
    !RELEASE_DIGEST.test(image) ||
    !/^[a-f0-9]{40}$/.test(source) ||
    !/^[a-f0-9]{40}$/.test(motionSource)
  )
    throw new Error("Staging graphs require pinned image and source revisions");
  assertPublicTree(motion);
  const host = await readStagingHost(shell);
  const { version: original, ...body } = readMotionRelease(
    JSON.parse(await readFile(join(motion, "release.json"), "utf8")),
  );
  if (body.source !== motionSource)
    throw new Error("Staging Motion artifact differs from pinned source");
  await mkdir(out);
  const motionDir = join(out, "motion");
  await mkdir(motionDir);
  await cp(join(motion, "files"), join(motionDir, "files"), {
    recursive: true,
    force: false,
    errorOnExist: true,
  });
  const motionGraph = await finishGraph(motionDir, MOTION_PRODUCT, host, body);
  const previous = await gameGraph(join(out, "game-previous"), host, source, 1);
  const n = await gameGraph(join(out, "game-n"), host, source, 2);
  const receipt = {
    environment: STAGING_ENV,
    image,
    source,
    motionSource,
    hostFingerprint: host.fingerprint,
    hostFiles: host.files,
    registryContract: {
      products: [
        { name: MOTION_PRODUCT, serviceUrl: STAGING_MOTION_SERVICE },
        { name: GAME_PRODUCT, serviceUrl: STAGING_GAME_SERVICE },
      ],
      appDelivery: [GAME_PRODUCT],
      services: composed.services,
    },
    motionOriginal: original,
    motion: motionGraph.version,
    gameN: n.version,
    gamePrevious: previous.version,
  };
  await writeFile(join(out, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", {
    flag: "wx",
  });
  return receipt;
}

if (import.meta.main) {
  const [shell, motion, out, image, source, motionSource] = process.argv.slice(2);
  if (!shell || !motion || !out || !image || !source || !motionSource)
    throw new Error(
      "Usage: staging-graphs.ts <shell> <Motion artifact> <output> <image digest> <platform SHA> <Motion SHA>",
    );
  console.log(
    JSON.stringify(await buildStagingGraphs(shell, motion, out, image, source, motionSource)),
  );
}
