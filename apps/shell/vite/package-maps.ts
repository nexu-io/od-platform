import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import type { Plugin, Rolldown } from "vite";
import { MOTION_PACKAGE } from "../../../registry/motion-delivery.ts";
import { isWithin, jsFile, sha256 } from "../../../scripts/lib/symbol-manifest.ts";
import { compositionFile, motionPackageMaps } from "../env.ts";

const motionSourceRoot = "/__od_motion_sources__";
interface PackageReceipt {
  jsSha256: string;
  mapSha256: string | null;
}
interface PackageManifest {
  sourceCommit: string;
  files: Record<string, PackageReceipt>;
}

export function packageMaps() {
  const mappedFiles = new Set<string>();
  const generatedFiles = new Set<string>();
  if (!motionPackageMaps)
    return {
      source: null,
      plugin: undefined,
      mappedFiles,
      generatedFiles,
      dist: resolve(
        import.meta.dirname,
        "../../..",
        ".compose/node_modules",
        MOTION_PACKAGE,
        "dist",
      ),
    };
  if (!compositionFile) throw new Error("Motion package maps require a composition");
  const stage = resolve(motionPackageMaps);
  const dist = resolve(
    createRequire(compositionFile).resolve(`${MOTION_PACKAGE}/open-design.json`),
    "..",
  );
  const manifest = JSON.parse(
    readFileSync(join(stage, "manifest.json"), "utf8"),
  ) as PackageManifest;
  if (!/^[a-f0-9]{40}$/.test(manifest.sourceCommit))
    throw new Error("Invalid Motion package source commit");
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !jsFile.test(entry.name)) continue;
    const file = relative(dist, join(entry.parentPath, entry.name));
    if (!Object.hasOwn(manifest.files, file))
      throw new Error(`Missing Motion package receipt: ${file}`);
  }
  for (const [file, receipt] of Object.entries(manifest.files)) {
    if (isAbsolute(file) || !isWithin(dist, resolve(dist, file)) || !jsFile.test(file))
      throw new Error("Invalid Motion package receipt path");
    if (sha256(readFileSync(join(dist, file))) !== receipt.jsSha256)
      throw new Error(`Motion package JS hash mismatch: ${file}`);
    if (
      receipt.mapSha256 !== null &&
      sha256(readFileSync(join(stage, file + ".map"))) !== receipt.mapSha256
    )
      throw new Error(`Motion package map hash mismatch: ${file}`);
  }
  for (const [file, receipt] of Object.entries(manifest.files)) {
    (receipt.mapSha256 === null ? generatedFiles : mappedFiles).add(file);
  }
  const plugin: Plugin = {
    name: "od:motion-package-maps",
    apply: "build",
    enforce: "pre",
    load(id) {
      const input = id.replace(/\?worker_file(?:&.*)?$/, "");
      if (!isWithin(dist, input)) return;
      const file = relative(dist, input);
      const receipt = manifest.files[file];
      if (!receipt?.mapSha256) return;
      const code = readFileSync(input, "utf8");
      const map = JSON.parse(
        readFileSync(join(stage, file + ".map"), "utf8"),
      ) as Rolldown.SourceMap & { sourceRoot?: string };
      if (
        map.version !== 3 ||
        map.sourceRoot ||
        !map.sources.length ||
        !/[^;]/.test(map.mappings) ||
        map.sourcesContent?.length !== map.sources.length ||
        !map.sourcesContent.every((source) => typeof source === "string")
      )
        this.error(`Invalid Motion package map: ${file}`);
      map.sources = map.sources.map((source) => {
        if (!source || isAbsolute(source)) this.error(`Invalid Motion package source: ${file}`);
        const original = resolve(motionSourceRoot, "packages/motion/dist", file, "..", source);
        if (!isWithin(motionSourceRoot, original))
          this.error(`Motion source outside repository: ${file}`);
        return original;
      });
      return { code, map };
    },
  };
  return { source: manifest.sourceCommit, plugin, mappedFiles, generatedFiles, dist };
}

export function motionOriginalSource(path: string) {
  return isWithin(motionSourceRoot, path) ? relative(motionSourceRoot, path) : undefined;
}
