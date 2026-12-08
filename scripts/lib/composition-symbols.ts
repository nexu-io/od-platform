import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { bindSymbols, isWithin } from "./symbol-manifest.ts";

export function selectPackageMaps({
  motionDir,
  tarball,
  packageMaps,
  legacyPackageMaps,
  source,
}: {
  motionDir: string | undefined;
  tarball: string | undefined;
  packageMaps: string | undefined;
  legacyPackageMaps: boolean;
  source: string | undefined;
}) {
  if (legacyPackageMaps) {
    if (packageMaps) throw new Error("Legacy composition cannot specify package maps");
    return undefined;
  }
  const stage = resolve(
    packageMaps ??
      (motionDir
        ? join(
            existsSync(join(motionDir, "packages/motion/package.json"))
              ? motionDir
              : resolve(motionDir, "../.."),
            ".artifacts/motion-package-sourcemaps",
          )
        : join(dirname(tarball!), "motion-package-sourcemaps")),
  );
  const manifest = join(stage, "manifest.json");
  if (!existsSync(manifest))
    throw new Error("Missing private Motion package maps (specify --package-maps)");
  const { sourceCommit } = JSON.parse(readFileSync(manifest, "utf8")) as { sourceCommit: string };
  if (source && sourceCommit !== source)
    throw new Error("Motion package source does not match release source");
  return stage;
}

export function newSymbolStage(output: string) {
  return join(import.meta.dirname, "../../.compose", `.symbols-${basename(output)}`, randomUUID());
}

export function checkedSymbolStage(protectedPaths: string[], stage: string) {
  if (
    existsSync(stage) ||
    protectedPaths.some((path) => isWithin(path, stage) || isWithin(stage, path))
  )
    throw new Error("Symbol stage must be a new private directory outside the output");
  return stage;
}

export function bindMotionSymbols(stage: string, artifact: string) {
  const { version } = JSON.parse(readFileSync(join(artifact, "release.json"), "utf8")) as {
    version: string;
  };
  bindSymbols(stage, join(artifact, "files"), version);
}
