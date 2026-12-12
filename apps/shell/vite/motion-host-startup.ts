import { basename } from "node:path";
import { gzipSync } from "node:zlib";
import type { Rolldown } from "vite";
import { MAX_MOTION_HOST_HINTS, type SharedSpecifier } from "../../../registry/motion-delivery.ts";

type HostChunk = Pick<
  Rolldown.OutputChunk,
  "type" | "fileName" | "isEntry" | "facadeModuleId" | "imports" | "code"
>;

const mountImports: readonly SharedSpecifier[] = [
  "react-router",
  "@opendesignai/shell-sdk/react",
  "react-dom",
  "react",
  "react-dom/client",
  "@opendesignai/shell-sdk",
  "@opendesignai/contracts",
  "react/jsx-runtime",
];

export function startupHints(
  bundle: Record<string, HostChunk | { type: "asset" }>,
  entries: Map<SharedSpecifier, string>,
) {
  const shell = Object.values(bundle).find(
    (chunk) =>
      chunk.type === "chunk" &&
      chunk.isEntry &&
      basename(chunk.facadeModuleId ?? "") === "index.html",
  );
  if (shell?.type !== "chunk") return;
  const eager = new Set([shell.fileName]);
  for (const file of eager) {
    const chunk = bundle[file];
    if (chunk?.type !== "chunk") return;
    for (const imported of chunk.imports) eager.add(imported);
  }
  const hints = new Map<string, SharedSpecifier[]>();
  let bytes = 0;
  for (const name of mountImports) {
    const file = entries.get(name);
    const entry = file && bundle[file];
    if (!entry || entry.type !== "chunk") return;
    for (const path of [entry.fileName, ...entry.imports]) {
      if (eager.has(path)) continue;
      const names = hints.get(path);
      if (names) {
        names.push(name);
        continue;
      }
      const dependency = bundle[path];
      if (dependency?.type !== "chunk") return;
      bytes += gzipSync(dependency.code, { level: 9 }).length;
      hints.set(path, [name]);
      if (hints.size > MAX_MOTION_HOST_HINTS || bytes > 32 * 1024) return;
    }
  }
  return Array.from(hints, ([file, names]) => ({ names, url: `/${file}` }));
}
