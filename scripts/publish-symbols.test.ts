import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { debugIdBanner, sha256, type SymbolManifest } from "./lib/symbol-manifest.ts";
import { receiptWarnings } from "./lib/symbol-receipt.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const source = "a".repeat(40);
const digest = `sha256:${"b".repeat(64)}`;
const expected = { product: "shell", source, digest } as const;

function stageFixture(root: string) {
  const stage = join(root, "stage");
  const publicDir = join(root, "public");
  mkdirSync(stage);
  mkdirSync(publicDir);
  const debugId = randomUUID();
  const js = debugIdBanner(debugId) + "\n//# debugId=" + debugId + "\n";
  const map = JSON.stringify({ version: 3, sources: [], names: [], mappings: "", debugId });
  const manifest: SymbolManifest = {
    schema: 1,
    buildId: randomUUID(),
    sources: { platform: source, motion: null },
    release: { product: "shell", digest: null, name: null, snapshotIds: [] },
    files: {
      "App.js": {
        debugId,
        jsSha256: sha256(js),
        mapSha256: sha256(map),
        url: null,
        owner: "generated",
      },
    },
  };
  writeFileSync(join(publicDir, "App.js"), js);
  writeFileSync(join(stage, "App.js"), js);
  writeFileSync(join(stage, "App.js.map"), map);
  writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest));
  return { stage, publicDir, manifest };
}

it.each(["missing-metadata", "map-mismatch", "sentry-not-uploaded", "uploaded"])(
  "emits a private receipt and treats %s as advisory",
  (scenario) => {
    using dir = tempDirectory("symbols-upload-");
    const { stage, publicDir, manifest } = stageFixture(dir.path);
    const receipt = join(dir.path, "receipt.json");
    const calls = join(dir.path, "calls");
    const bin = join(dir.path, "bin");
    mkdirSync(bin);
    for (const name of ["npx", "aws"]) {
      writeFileSync(join(bin, name), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n', {
        mode: 0o700,
      });
    }
    if (scenario === "missing-metadata") {
      writeFileSync(join(stage, "manifest.json"), JSON.stringify({ ...manifest, files: {} }));
    } else if (scenario === "map-mismatch") {
      writeFileSync(join(stage, "App.js.map"), "{}");
    }
    const result = spawnSync(
      process.execPath,
      [
        "scripts/publish-symbols.ts",
        "--stage",
        stage,
        "--public",
        publicDir,
        "--receipt",
        receipt,
        "--product",
        "shell",
        "--source",
        source,
        "--digest",
        digest,
        "--attempt",
        "42.1",
        "--bucket",
        "fixture",
        "--sentry-upload",
        "--snapshot",
        "snapshot-1",
      ],
      {
        encoding: "utf8",
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          CALLS: calls,
          SENTRY_ORG: scenario === "uploaded" ? "fixture" : "",
          SENTRY_PROJECT: scenario === "uploaded" ? "fixture" : "",
          SENTRY_AUTH_TOKEN: scenario === "uploaded" ? "fixture" : "",
        },
      },
    );
    expect(result.status).toBe(0);
    const value: unknown = JSON.parse(readFileSync(receipt, "utf8"));
    const warnings = receiptWarnings(value, expected);
    expect(warnings).toEqual(scenario === "uploaded" ? [] : [scenario]);
    const invocation = readFileSync(calls, "utf8");
    expect(invocation).toContain(`receipts/shell/${digest}/42.1/receipt.json`);
    const verified = scenario === "uploaded" || scenario === "sentry-not-uploaded";
    expect(value).toMatchObject(
      verified
        ? {
            manifest: {
              release: { name: `shell@${digest}`, snapshotIds: ["snapshot-1"] },
              files: { "App.js": { ...manifest.files["App.js"], url: "/App.js" } },
            },
          }
        : { manifest: scenario === "map-mismatch" ? manifest : null },
    );
    expect(invocation.includes(`releases/shell/${digest}/42.1/symbols.tar.gz`)).toBe(verified);
    expect(invocation.includes("sentry-cli sourcemaps upload --release shell@")).toBe(
      scenario === "uploaded",
    );
    expect(invocation.includes("--no-rewrite --validate --strict --wait")).toBe(
      scenario === "uploaded",
    );
    expect(receiptWarnings(value, expected, "c".repeat(64))).toEqual(
      verified ? ["map-mismatch"] : [scenario],
    );
    expect(result.stderr.includes(scenario)).toBe(scenario !== "uploaded");
    expect(result.stdout + result.stderr).not.toContain(manifest.files["App.js"]!.debugId);
  },
);
