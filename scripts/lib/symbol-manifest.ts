import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MOTION_PRODUCT, MOTION_RELEASES_PATH } from "../../registry/motion-delivery.ts";
import { assertPublicTree } from "./public-tree.ts";

export const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export const jsFile = /\.(?:[cm]?js)$/;
const debugIdComment =
  /^\/\/# debugId=([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/gm;

export function debugIdBanner(id: string) {
  return `;(()=>{try{var g=globalThis,s=new Error().stack;s&&(g._sentryDebugIds=g._sentryDebugIds||{},g._sentryDebugIds[s]="${id}")}catch{}})();`;
}

export function finalDebugId(code: string): string | undefined {
  const ids = [...code.matchAll(debugIdComment)];
  const id = ids[0]?.[1];
  if (!id || ids.length !== 1) return;
  if (/^\s*(?:\/\/|\/\*)[#@]\s*sourceMappingURL=/m.test(code)) return;
  const banner = debugIdBanner(id);
  if (code.indexOf(banner) >= 0 && code.indexOf(banner) === code.lastIndexOf(banner)) return id;
}

interface SymbolFile {
  debugId: string;
  jsSha256: string;
  mapSha256: string;
  owner: string;
  url: string | null;
}

export interface SymbolManifest {
  schema: 1;
  buildId: string;
  sources: { platform: string | null; motion: string | null };
  release: {
    product: "shell" | typeof MOTION_PRODUCT;
    digest: string | null;
    name: string | null;
    snapshotIds: string[];
  };
  files: Record<string, SymbolFile>;
}

export function privateWrite(root: string, file: string, content: string) {
  const path = resolve(root, file);
  if (!isWithin(root, path)) throw new Error("Invalid private symbol path");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { mode: 0o600, flag: "wx" });
}

export function readSymbolManifest(stage: string): SymbolManifest {
  const manifest = JSON.parse(readFileSync(join(stage, "manifest.json"), "utf8")) as SymbolManifest;
  if (
    manifest.schema !== 1 ||
    (manifest.release.product !== "shell" && manifest.release.product !== MOTION_PRODUCT)
  )
    throw new Error("Invalid final symbol manifest");
  return manifest;
}

export function verifySymbolFiles(stage: string, manifest: SymbolManifest, publicDir?: string) {
  if (publicDir) assertPublicTree(publicDir);
  const seen = new Map<string, string>();
  const files = new Set(Object.keys(manifest.files));
  if (!files.size) throw new Error("Empty final symbol manifest");
  for (const entry of readdirSync(stage, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = relative(stage, join(entry.parentPath, entry.name));
    if (
      !entry.isFile() ||
      (file !== "manifest.json" &&
        !files.has(file) &&
        !(file.endsWith(".map") && files.has(file.slice(0, -4))))
    )
      throw new Error(`Unexpected private symbol file: ${file}`);
  }
  for (const [file, receipt] of Object.entries(manifest.files)) {
    if (isAbsolute(file) || !isWithin(stage, resolve(stage, file)) || !jsFile.test(file))
      throw new Error("Invalid symbol file path");
    const js = readFileSync(join(stage, file));
    const map = readFileSync(join(stage, file + ".map"));
    if (
      typeof receipt.debugId !== "string" ||
      sha256(js) !== receipt.jsSha256 ||
      sha256(map) !== receipt.mapSha256 ||
      finalDebugId(js.toString()) !== receipt.debugId ||
      (JSON.parse(map.toString()) as { debugId?: string }).debugId !== receipt.debugId ||
      (publicDir && sha256(readFileSync(join(publicDir, file))) !== receipt.jsSha256)
    ) {
      throw new Error(`Symbol bytes do not match: ${file}`);
    }
    if (seen.has(receipt.debugId)) throw new Error(`Duplicate Debug ID: ${file}`);
    seen.set(receipt.debugId, file);
  }
  if (publicDir) {
    for (const entry of readdirSync(publicDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !jsFile.test(entry.name)) continue;
      const file = relative(publicDir, join(entry.parentPath, entry.name));
      if (!files.has(file)) throw new Error(`Missing final symbol receipt: ${file}`);
    }
  }
}

export function bindSymbols(stage: string, publicDir: string, digest: string, snapshotId?: string) {
  const manifest = readSymbolManifest(stage);
  const remote = manifest.release.product === MOTION_PRODUCT;
  if (!(remote ? /^[a-f0-9]{64}$/ : /^sha256:[a-f0-9]{64}$/).test(digest))
    throw new Error("Invalid symbol release digest");
  if (manifest.release.digest && manifest.release.digest !== digest)
    throw new Error("Symbol build is already bound to another release");
  verifySymbolFiles(stage, manifest, publicDir);
  manifest.release.digest = digest;
  manifest.release.name = `${manifest.release.product}@${digest}`;
  if (snapshotId && !manifest.release.snapshotIds.includes(snapshotId)) {
    manifest.release.snapshotIds.push(snapshotId);
  }
  for (const [file, receipt] of Object.entries(manifest.files)) {
    receipt.url = remote ? `${MOTION_RELEASES_PATH}${digest}/${file}` : `/${file}`;
  }
  writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
