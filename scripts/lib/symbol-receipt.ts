import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MOTION_PRODUCT,
  MOTION_RELEASES_PATH,
  isRecord,
  isReleaseFile,
  isReleaseVersion,
} from "../../registry/motion-delivery.ts";
import { finalDebugId, jsFile, sha256, type SymbolManifest } from "./symbol-manifest.ts";

export interface SymbolRelease {
  product: SymbolManifest["release"]["product"];
  digest: string;
  source: string;
  files?: Record<string, string>;
  publicDir?: string;
  motionSource?: string | null;
}

const commit = /^[a-f0-9]{40}$/;
const debugId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function releaseName({ product, digest }: Pick<SymbolRelease, "product" | "digest">) {
  return `${product}@${digest}`;
}

export function manifestMetadata(value: unknown): value is SymbolManifest {
  if (
    !isRecord(value) ||
    value.schema !== 1 ||
    typeof value.buildId !== "string" ||
    !value.buildId ||
    !isRecord(value.sources) ||
    ![value.sources.platform, value.sources.motion].every(
      (ref) => ref === null || (typeof ref === "string" && commit.test(ref)),
    ) ||
    !isRecord(value.release) ||
    (value.release.product !== "shell" && value.release.product !== MOTION_PRODUCT) ||
    !(value.release.digest === null || typeof value.release.digest === "string") ||
    !(value.release.name === null || typeof value.release.name === "string") ||
    !Array.isArray(value.release.snapshotIds) ||
    !value.release.snapshotIds.every(
      (id: unknown) => typeof id === "string" && /^[\w.-]{1,128}$/.test(id),
    ) ||
    !isRecord(value.files) ||
    !Object.keys(value.files).length
  )
    return false;
  const ids = new Set<string>();
  for (const [path, file] of Object.entries(value.files)) {
    if (
      !isReleaseFile(path) ||
      !jsFile.test(path) ||
      !isRecord(file) ||
      typeof file.debugId !== "string" ||
      !debugId.test(file.debugId) ||
      ids.has(file.debugId) ||
      !isReleaseVersion(file.jsSha256) ||
      !isReleaseVersion(file.mapSha256) ||
      typeof file.owner !== "string" ||
      !file.owner ||
      !(file.url === null || typeof file.url === "string")
    )
      return false;
    ids.add(file.debugId);
  }
  return true;
}

export function matchesReleaseSource(manifest: SymbolManifest, expected: SymbolRelease) {
  return (
    manifest.release.product === expected.product &&
    (expected.product === "shell" ? manifest.sources.platform : manifest.sources.motion) ===
      expected.source &&
    (expected.motionSource === undefined || manifest.sources.motion === expected.motionSource)
  );
}

export function matchesRelease(manifest: SymbolManifest, expected: SymbolRelease) {
  const { product, digest, name } = manifest.release;
  if (
    !matchesReleaseSource(manifest, expected) ||
    digest !== expected.digest ||
    name !== releaseName(expected)
  )
    return false;
  const prefix = product === "shell" ? "/" : `${MOTION_RELEASES_PATH}${digest}/`;
  if (!Object.entries(manifest.files).every(([path, file]) => file.url === prefix + path))
    return false;
  if (!expected.files) return true;
  const files = Object.entries(expected.files).filter(([path]) => jsFile.test(path));
  return (
    Object.keys(manifest.files).length === files.length &&
    files.every(
      ([path, hash]) =>
        manifest.files[path]?.jsSha256 === hash &&
        (!expected.publicDir ||
          finalDebugId(readFileSync(join(expected.publicDir, path), "utf8")) ===
            manifest.files[path]?.debugId),
    )
  );
}

export interface UploadReceipt {
  schema: 1;
  release: Pick<SymbolRelease, "product" | "digest" | "source">;
  manifest: SymbolManifest | null;
  manifestSha256: string | null;
  verification: "verified" | "map-mismatch" | "missing-metadata" | "release-mismatch";
  sentry: "uploaded" | "not-configured" | "failed" | "skipped";
  archiveSha256: string | null;
}

export function receiptWarnings(
  value: unknown,
  expected: SymbolRelease,
  manifestHash?: string,
): string[] {
  if (!isRecord(value) || value.schema !== 1 || !isRecord(value.release))
    return ["missing-metadata"];
  if (
    value.release.product !== expected.product ||
    value.release.digest !== expected.digest ||
    value.release.source !== expected.source
  )
    return ["release-mismatch"];
  if (value.verification === "map-mismatch" || value.verification === "release-mismatch")
    return [value.verification];
  if (
    value.verification !== "verified" ||
    !manifestMetadata(value.manifest) ||
    !isReleaseVersion(value.manifestSha256)
  )
    return ["missing-metadata"];
  if (!matchesRelease(value.manifest, expected)) return ["release-mismatch"];
  if (
    sha256(JSON.stringify(value.manifest)) !== value.manifestSha256 ||
    (manifestHash !== undefined && value.manifestSha256 !== manifestHash)
  )
    return ["map-mismatch"];
  return [
    ...(value.sentry === "uploaded" ? [] : ["sentry-not-uploaded"]),
    ...(isReleaseVersion(value.archiveSha256) ? [] : ["archive-not-uploaded"]),
  ];
}

export function readReceiptWarnings(
  path: string | undefined,
  expected: SymbolRelease,
  manifestHash?: string,
) {
  if (!path) return ["missing-receipt"];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return ["missing-receipt"];
  }
  try {
    return receiptWarnings(JSON.parse(text) as unknown, expected, manifestHash);
  } catch {
    return ["missing-metadata"];
  }
}

export function warnSymbols(expected: SymbolRelease, warnings: string[]) {
  const messages = warnings.map((warning) => `${releaseName(expected)}: ${warning}`);
  for (const message of messages) console.warn(`Symbol upload warning: ${message}`);
  return messages;
}
