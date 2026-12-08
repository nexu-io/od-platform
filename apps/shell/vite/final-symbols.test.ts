import { readFileSync, writeFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { build } from "vite";
import { expect, it } from "vitest";
import {
  bindSymbols,
  readSymbolManifest,
  verifySymbolFiles,
} from "../../../scripts/lib/symbol-manifest.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { finalSymbols } from "./final-symbols.ts";

async function buildVersion(root: string, name: string, source: string, hashed = false) {
  const input = join(root, "entry.ts");
  writeFileSync(input, source);
  const out = join(root, name);
  const stage = join(root, ".symbols-" + name);
  await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: finalSymbols("shell", stage),
    build: {
      outDir: out,
      rolldownOptions: {
        input,
        output: { entryFileNames: hashed ? "assets/same-[hash].js" : "assets/same.js" },
      },
    },
  });
  const manifest = readSymbolManifest(stage);
  verifySymbolFiles(stage, manifest, out);
  const [file] = Object.keys(manifest.files);
  expect(file).toBeDefined();
  return { stage, out, file: file!, source, manifest };
}

function resolveFrame(
  version: Awaited<ReturnType<typeof buildVersion>>,
  archive: Map<string, { stage: string; file: string }>,
) {
  const context: Record<string, Record<string, string> | undefined> = {};
  const code = readFileSync(join(version.out, version.file), "utf8");
  const url = "/" + version.file;
  let frame: RegExpExecArray | null = null;
  try {
    runInNewContext(code, context, { filename: url });
  } catch (error) {
    if (!(error instanceof Object) && typeof error !== "object") throw error;
    frame = new RegExp(`${url}:(\\d+):(\\d+)`).exec((error as Error).stack ?? "");
  }
  expect(frame).not.toBeNull();
  const ids = Object.values(context["_sentryDebugIds"] ?? {});
  expect(ids).toHaveLength(1);
  const symbol = archive.get(ids[0]!);
  expect(symbol).toBeDefined();
  const raw = JSON.parse(readFileSync(join(symbol!.stage, symbol!.file + ".map"), "utf8"));
  const original = new SourceMap(raw).findEntry(Number(frame![1]) - 1, Number(frame![2]) - 1);
  if (!("originalSource" in original)) throw new Error("Unmapped sentinel frame");
  expect(raw.sourcesContent[raw.sources.indexOf(original.originalSource)]).toBe(version.source);
  const line = version.source.split("\n").findIndex((text) => text.includes("new Error"));
  expect(original.originalLine).toBe(line);
  expect(original.originalColumn).toBe(version.source.split("\n")[line]!.indexOf("Error"));
  return ids[0];
}

it("uses actual Debug IDs, not URL or the current pointer, for same-name, A/B and rollback frames", async () => {
  using dir = tempDirectory("od-symbol-versions-");
  const a = await buildVersion(dir.path, "a", 'throw new Error("sentinel");\n');
  const b = await buildVersion(dir.path, "b", '\n\n  throw new Error("sentinel");\n');
  expect(a.file).toBe(b.file);
  const archive = new Map<string, { stage: string; file: string }>();
  for (const [artifact, suffix] of [
    [a, "a"],
    [b, "b"],
  ] as const) {
    const manifest = bindSymbols(
      artifact.stage,
      artifact.out,
      "sha256:" + suffix.repeat(64),
      "snapshot-" + suffix,
    );
    const receipt = manifest.files[artifact.file]!;
    expect(manifest.release.name).toBe("shell@sha256:" + suffix.repeat(64));
    expect(manifest.release.snapshotIds).toEqual(["snapshot-" + suffix]);
    expect(receipt.url).toBe("/assets/same.js");
    archive.set(receipt.debugId, { stage: artifact.stage, file: artifact.file });
  }
  expect(archive.size).toBe(2);
  const before = resolveFrame(a, archive);
  const during = resolveFrame(b, archive);
  expect(during).not.toBe(before);
  expect(resolveFrame(a, archive)).toBe(before);
  expect(resolveFrame(b, archive)).toBe(during);
  expect(resolveFrame(a, archive)).toBe(before);
});

it("includes the injection in hashed names and rejects final byte drift", async () => {
  using dir = tempDirectory("od-symbol-hash-");
  const source = 'throw new Error("sentinel");\n';
  const a = await buildVersion(dir.path, "a", source, true);
  const b = await buildVersion(dir.path, "b", source, true);
  expect(a.file).not.toBe(b.file);
  writeFileSync(join(a.out, a.file), "changed");
  expect(() => verifySymbolFiles(a.stage, a.manifest, a.out)).toThrow("Symbol bytes do not match");
});
