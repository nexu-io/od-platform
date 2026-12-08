import { readFileSync, writeFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { build } from "vite";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { expect, it } from "vitest";
import {
  bindSymbols,
  debugIdBanner,
  readSymbolManifest,
  verifySymbolFiles,
} from "../../../scripts/lib/symbol-manifest.ts";
import { hasSourceMapDirective } from "../../../scripts/lib/symbol-comments.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { finalSymbols } from "./final-symbols.ts";

async function buildVersion(
  root: string,
  name: string,
  source: string,
  hashed = false,
  product: "shell" | typeof MOTION_PRODUCT = "shell",
) {
  const input = join(root, "entry.ts");
  writeFileSync(input, source);
  const out = join(root, name);
  const stage = join(root, ".symbols-" + name);
  await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: finalSymbols(product, stage),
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
  bindSymbols(b.stage, b.out, "sha256:" + "a".repeat(64));
  expect(() => bindSymbols(b.stage, b.out, "sha256:" + "b".repeat(64))).toThrow("already bound");
  writeFileSync(join(b.stage, "unexpected.map"), "{}");
  expect(() => verifySymbolFiles(b.stage, b.manifest, b.out)).toThrow(
    "Unexpected private symbol file",
  );
  writeFileSync(join(a.out, a.file), "changed");
  expect(() => verifySymbolFiles(a.stage, a.manifest, a.out)).toThrow("Symbol bytes do not match");
});

it("decodes mixed host and remote stack frames using their own Debug IDs and release tuples", async () => {
  using dir = tempDirectory("od-symbol-mixed-");
  const host = await buildVersion(
    dir.path,
    "host",
    'globalThis.hostFrame = () => { throw new Error("mixed"); };\n',
  );
  const remote = await buildVersion(
    dir.path,
    "remote",
    "\nglobalThis.remoteFrame = () => globalThis.hostFrame();\n",
    false,
    MOTION_PRODUCT,
  );
  const hostManifest = bindSymbols(host.stage, host.out, "sha256:" + "a".repeat(64));
  const remoteManifest = bindSymbols(remote.stage, remote.out, "b".repeat(64));
  const hostReceipt = hostManifest.files[host.file]!;
  const remoteReceipt = remoteManifest.files[remote.file]!;
  expect(hostReceipt.debugId).not.toBe(remoteReceipt.debugId);
  const context: Record<string, unknown> = {};
  for (const [artifact, receipt] of [
    [host, hostReceipt],
    [remote, remoteReceipt],
  ] as const) {
    runInNewContext(readFileSync(join(artifact.out, artifact.file), "utf8"), context, {
      filename: receipt.url!,
    });
  }
  let stack = "";
  try {
    (context.remoteFrame as () => void)();
  } catch (error) {
    stack = (error as Error).stack ?? "";
  }
  expect(stack).not.toBe("");
  const registrations = context["_sentryDebugIds"] as Record<string, string>;
  expect(Object.values(registrations)).toHaveLength(2);
  const archives = new Map([
    [hostReceipt.debugId, host],
    [remoteReceipt.debugId, remote],
  ]);
  for (const [artifact, receipt, originalLine, token] of [
    [host, hostReceipt, 0, "Error"],
    [remote, remoteReceipt, 1, "hostFrame"],
  ] as const) {
    const registration = Object.entries(registrations).find(([registered]) =>
      registered.includes(receipt.url! + ":"),
    );
    const selected = archives.get(registration?.[1] ?? "");
    expect(selected).toBe(artifact);
    const frame = new RegExp(receipt.url! + ":(\\d+):(\\d+)").exec(stack);
    expect(frame).not.toBeNull();
    const map = JSON.parse(readFileSync(join(selected!.stage, selected!.file + ".map"), "utf8"));
    const original = new SourceMap(map).findEntry(Number(frame![1]) - 1, Number(frame![2]) - 1);
    if (!("originalSource" in original)) throw new Error("Unmapped mixed stack frame");
    expect(map.sourcesContent[map.sources.indexOf(original.originalSource)]).toBe(artifact.source);
    expect(original.originalLine).toBe(originalLine);
    expect(original.originalColumn).toBe(artifact.source.split("\n")[originalLine]!.indexOf(token));
  }
});

it("rejects an emitted worker JS asset with an empty private map", async () => {
  using dir = tempDirectory("od-empty-worker-map-");
  const input = join(dir.path, "entry.js");
  writeFileSync(input, 'console.log("entry");');
  const id = "a0000000-0000-4000-8000-000000000000";
  await expect(
    build({
      root: dir.path,
      configFile: false,
      logLevel: "silent",
      plugins: [
        ...finalSymbols("shell", join(dir.path, "symbols")),
        {
          name: "empty-worker-map",
          generateBundle() {
            this.emitFile({
              type: "asset",
              fileName: "assets/worker.js",
              source: `${debugIdBanner(id)}\nself.postMessage("worker");\n//# debugId=${id}`,
            });
            this.emitFile({
              type: "asset",
              fileName: "assets/worker.js.map",
              source: JSON.stringify({
                version: 3,
                sources: [],
                names: [],
                mappings: "",
                sourcesContent: [],
              }),
            });
          },
        },
      ],
      build: { write: false, rolldownOptions: { input } },
    }),
  ).rejects.toThrow("Missing final asset map");
});

it("rejects missing original-code maps rather than calling them generated facades", async () => {
  using dir = tempDirectory("od-missing-final-map-");
  const input = join(dir.path, "entry.js");
  writeFileSync(input, 'console.log("original");');
  await expect(
    build({
      root: dir.path,
      configFile: false,
      logLevel: "silent",
      plugins: [
        ...finalSymbols("shell", join(dir.path, "symbols")),
        {
          name: "remove-map",
          generateBundle(_options, bundle) {
            for (const file of Object.keys(bundle))
              if (file.endsWith(".js.map")) delete bundle[file];
          },
        },
      ],
      build: { write: false, rolldownOptions: { input } },
    }),
  ).rejects.toThrow("Missing original-code map");
});

it("recognizes inline map directives without confusing source text in strings", () => {
  expect(hasSourceMapDirective('console.log("//# sourceMappingURL=literal");')).toBe(false);
  expect(hasSourceMapDirective('console.log("a"); //# sourceMappingURL=private.map')).toBe(true);
  expect(
    hasSourceMapDirective(
      'console.log("a"); /*# sourceMappingURL=data:application/json;base64,e30= */',
    ),
  ).toBe(true);
});
