import { readFileSync } from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";
import { join, resolve } from "node:path";
import { MOTION_PRODUCT, MOTION_RELEASES_PATH } from "../registry/motion-delivery.ts";
import { readSymbolManifest, verifySymbolFiles } from "./lib/symbol-manifest.ts";

const [stage, publicDir, motionDir, kind] = process.argv.slice(2);
if (!stage || !publicDir || !motionDir || !kind || !["b4", "remote", "host"].includes(kind))
  throw new Error(
    "Usage: check-symbol-sentinels.ts <stage> <public-dir> <motion-dir> <b4|remote|host>",
  );
const manifest = readSymbolManifest(stage);
verifySymbolFiles(stage, manifest, publicDir);
if (kind === "remote") {
  const release = JSON.parse(readFileSync(join(publicDir, "../release.json"), "utf8")) as {
    version: string;
    source: string;
    files: Record<string, string>;
  };
  if (
    manifest.release.product !== MOTION_PRODUCT ||
    manifest.release.digest !== release.version ||
    manifest.release.name !== `${MOTION_PRODUCT}@${release.version}` ||
    manifest.sources.motion !== release.source
  )
    throw new Error("Remote symbols have the wrong release tuple");
  for (const [file, receipt] of Object.entries(manifest.files)) {
    if (
      receipt.url !== `${MOTION_RELEASES_PATH}${release.version}/${file}` ||
      receipt.jsSha256 !== release.files[file]
    )
      throw new Error("Remote symbol receipt does not match release inventory");
  }
}

function position(code: string, index: number): [number, number] {
  if (index < 0) throw new Error("Sentinel token is missing");
  const lines = code.slice(0, index).split("\n");
  return [lines.length - 1, lines.at(-1)!.length];
}

function checkSentinel(
  source: string,
  originalSource: string,
  token: string,
  expectedFile?: string,
) {
  const [line, column] = position(source, source.indexOf(`"${token}"`));
  for (const [file, receipt] of Object.entries(manifest.files)) {
    if (expectedFile && expectedFile !== file) continue;
    const map = JSON.parse(
      readFileSync(join(stage!, file + ".map"), "utf8"),
    ) as SourceMapPayload & {
      debugId: string;
    };
    if (!map.sources.includes(originalSource)) continue;
    const code = readFileSync(join(stage!, file), "utf8");
    const generated = code.indexOf(`"${token}"`);
    const index = generated < 0 ? code.indexOf("`" + token + "`") : generated;
    if (index < 0) continue;
    const [generatedLine, generatedColumn] = position(code, index);
    const entry = new SourceMap(map).findEntry(generatedLine, generatedColumn);
    if (
      !("originalSource" in entry) ||
      entry.originalSource !== originalSource ||
      entry.originalLine !== line ||
      entry.originalColumn !== column ||
      map.sourcesContent?.[map.sources.indexOf(originalSource)] !== source ||
      map.debugId !== receipt.debugId
    ) {
      throw new Error(`Wrong sentinel mapping: ${token}`);
    }
    console.log(`${kind}: ${token} -> ${line + 1}:${column + 1} (exact)`);
    return;
  }
  throw new Error(`Missing sentinel mapping: ${token}`);
}

for (const [file, token] of [
  ["studio/src/motion/ArtifactViewer.tsx", "motion-project-editor"],
  ["studio/src/game/GameAgentSetup.tsx", "om-game-launch-setup"],
] as const) {
  checkSentinel(
    readFileSync(join(motionDir, file), "utf8"),
    `app:///${MOTION_PRODUCT}/${file}`,
    token,
  );
}

if (kind === "host") {
  const metadata = JSON.parse(readFileSync(join(publicDir, ".od-motion-host.json"), "utf8")) as {
    files: Record<string, string>;
  };
  for (const [url, hash] of Object.entries(metadata.files)) {
    if (manifest.files[url.slice(1)]?.jsSha256 !== hash)
      throw new Error("Shared inventory hash mismatch");
  }
  const react = Object.keys(metadata.files)
    .map((url) => url.slice(1))
    .flatMap((file) => {
      const map = JSON.parse(readFileSync(join(stage!, file + ".map"), "utf8")) as SourceMapPayload;
      const source = map.sources.find((name) => name.endsWith("/react/cjs/react.production.js"));
      return source ? [{ file, source }] : [];
    })[0];
  if (!react) throw new Error("Missing shared React source");
  const path = resolve(import.meta.dirname, "..", react.source.replace("app:///platform/", ""));
  checkSentinel(readFileSync(path, "utf8"), react.source, "react.portal", react.file);
}

console.log(
  `${kind}: ${Object.keys(manifest.files).length} final JS receipts, zero wrong mappings, zero public maps`,
);
