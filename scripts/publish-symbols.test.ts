import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MOTION_PRODUCT, MOTION_RELEASES_PATH } from "../registry/motion-delivery.ts";
import { debugIdBanner, sha256, type SymbolManifest } from "./lib/symbol-manifest.ts";
import { receiptWarnings, type UploadReceipt } from "./lib/symbol-receipt.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

const source = "a".repeat(40);
const shellDigest = `sha256:${"b".repeat(64)}`;

function stageFixture(root: string, product: SymbolManifest["release"]["product"] = "shell") {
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
    sources: { platform: source, motion: product === MOTION_PRODUCT ? source : null },
    release: { product, digest: null, name: null, snapshotIds: [] },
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
  const manifestPath = join(stage, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const receipt = join(root, "receipt.json");
  const calls = join(root, "calls");
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "sentry-cli"),
    `#!/bin/sh
[ -z "${"${AWS_ACCESS_KEY_ID:-}"}" ] || exit 12
if [ "$1" = --version ]; then echo 'sentry-cli 2.58.6'; exit 0; fi
[ -n "${"${SENTRY_AUTH_TOKEN:-}"}" ] || exit 13
printf 'sentry-cli %s\\n' "$*" >> "$CALLS"
[ "$FAIL_SENTRY" != 1 ]
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(bin, "aws"),
    `#!/bin/sh
[ -z "${"${SENTRY_AUTH_TOKEN:-}"}" ] && [ -n "${"${AWS_ACCESS_KEY_ID:-}"}" ] || exit 14
printf 'aws %s\\n' "$*" >> "$CALLS"
case "$*" in
  *symbols.tar.gz*) [ "$FAIL_ARCHIVE" != 1 ];;
  *receipt.json*) [ "$FAIL_RECEIPT" != 1 ];;
esac
`,
    { mode: 0o700 },
  );
  const releaseDigest = product === "shell" ? shellDigest : "b".repeat(64);
  const expected = {
    product,
    source,
    digest: releaseDigest,
    files: { "App.js": sha256(js), "app.css": sha256("") },
    publicDir,
  };
  const prefix = product === "shell" ? "/" : `${MOTION_RELEASES_PATH}${releaseDigest}/`;
  const run = (scenario: string, output = receipt, publicPath = publicDir) =>
    spawnSync(
      process.execPath,
      [
        "scripts/publish-symbols.ts",
        "--stage",
        stage,
        "--public",
        publicPath,
        "--receipt",
        output,
        "--product",
        product,
        "--source",
        source,
        "--digest",
        releaseDigest,
        "--attempt",
        "42.1",
        "--bucket",
        "fixture",
        "--sentry-upload",
        "--sentry-cli",
        join(bin, "sentry-cli"),
        "--snapshot",
        "snapshot-1",
      ],
      {
        encoding: "utf8",
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          CALLS: calls,
          AWS_ACCESS_KEY_ID: "fixture",
          SENTRY_ORG: scenario === "sentry-not-uploaded" ? "" : "fixture",
          SENTRY_PROJECT: scenario === "sentry-not-uploaded" ? "" : "fixture",
          SENTRY_AUTH_TOKEN: scenario === "sentry-not-uploaded" ? "" : "fixture",
          FAIL_SENTRY: scenario === "sentry-failed" ? "1" : "0",
          FAIL_ARCHIVE: scenario === "archive-failed" ? "1" : "0",
          FAIL_RECEIPT: scenario === "receipt-failed" ? "1" : "0",
        },
      },
    );
  return { stage, publicDir, manifest, manifestPath, receipt, calls, expected, prefix, run };
}

it.each([
  ["missing-metadata", ["missing-metadata"]],
  ["map-mismatch", ["map-mismatch"]],
  ["release-mismatch", ["release-mismatch"]],
  ["sentry-not-uploaded", ["sentry-not-uploaded"]],
  ["sentry-failed", ["sentry-not-uploaded"]],
  ["archive-failed", ["archive-not-uploaded"]],
  ["receipt-failed", []],
  ["uploaded", []],
] as const)("emits an advisory private receipt for %s", (scenario, warnings) => {
  using dir = tempDirectory("symbols-upload-");
  const fixture = stageFixture(dir.path);
  const { stage, manifest, manifestPath, expected, run } = fixture;
  if (scenario === "missing-metadata") {
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, files: {} }));
  } else if (scenario === "map-mismatch") {
    writeFileSync(join(stage, "App.js.map"), "{}");
  } else if (scenario === "release-mismatch") {
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifest, sources: { platform: "d".repeat(40), motion: null } }),
    );
  }
  const initialManifest = readFileSync(manifestPath, "utf8");
  const result = run(scenario);
  expect(result.status).toBe(0);
  const value = JSON.parse(readFileSync(fixture.receipt, "utf8")) as UploadReceipt;
  expect(receiptWarnings(value, expected)).toEqual(warnings);
  const invocation = readFileSync(fixture.calls, "utf8");
  expect(invocation).toContain(`receipts/shell/${shellDigest}/42.1/receipt.json`);
  const verified = !["missing-metadata", "map-mismatch", "release-mismatch"].includes(scenario);
  expect(value.verification).toBe(verified ? "verified" : scenario);
  expect(readFileSync(manifestPath, "utf8") === initialManifest).toBe(!verified);
  expect(invocation.includes(`releases/shell/${shellDigest}/42.1/symbols.tar.gz`)).toBe(verified);
  expect(invocation.includes("sentry-cli sourcemaps upload --release shell@")).toBe(
    verified && scenario !== "sentry-not-uploaded",
  );
  expect(result.stderr.includes("receipt-not-archived")).toBe(scenario === "receipt-failed");
  expect(result.stdout + result.stderr).not.toContain(manifest.files["App.js"]!.debugId);
});

it.each(["shell", MOTION_PRODUCT] as const)(
  "validates the exact %s file graph, Debug IDs and receipt hash",
  (product) => {
    using dir = tempDirectory("symbols-verified-");
    const fixture = stageFixture(dir.path, product);
    const result = fixture.run("uploaded");
    expect(result.status).toBe(0);
    const value = JSON.parse(readFileSync(fixture.receipt, "utf8")) as UploadReceipt;
    const { manifest, expected, prefix } = fixture;
    expect(value).toMatchObject({
      manifest: {
        release: { name: `${product}@${expected.digest}`, snapshotIds: ["snapshot-1"] },
        files: {
          "App.js": { ...manifest.files["App.js"], url: prefix + "App.js" },
        },
      },
    });
    expect(receiptWarnings(value, expected, value.manifestSha256!)).toEqual([]);
    expect(receiptWarnings(value, expected, "c".repeat(64))).toEqual(["map-mismatch"]);
    expect(receiptWarnings(value, { ...expected, files: { "App.js": "f".repeat(64) } })).toEqual([
      "release-mismatch",
    ]);
    expect(receiptWarnings(value, { ...expected, files: {} })).toEqual(["release-mismatch"]);
    expect(receiptWarnings(value, { ...expected, motionSource: "e".repeat(40) })).toEqual([
      "release-mismatch",
    ]);
    value.manifest!.files["App.js"]!.debugId = randomUUID();
    value.manifestSha256 = sha256(JSON.stringify(value.manifest));
    expect(receiptWarnings(value, expected)).toEqual(["release-mismatch"]);
    const invocation = readFileSync(fixture.calls, "utf8");
    expect(invocation).toContain(`--release ${product}@${expected.digest} --url-prefix ~${prefix}`);
    expect(invocation).toContain("--no-rewrite --validate --strict --wait");
  },
);

it("rejects public or existing receipt destinations before external uploads", () => {
  using dir = tempDirectory("symbols-output-");
  const fixture = stageFixture(dir.path);
  const publicReceipt = join(fixture.publicDir, "receipt.json");
  expect(fixture.run("uploaded", publicReceipt).status).toBe(1);
  expect(existsSync(publicReceipt)).toBe(false);
  writeFileSync(fixture.receipt, "existing");
  expect(fixture.run("uploaded").status).toBe(1);
  expect(readFileSync(fixture.receipt, "utf8")).toBe("existing");
  expect(existsSync(fixture.calls)).toBe(false);
});
