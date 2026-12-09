import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { json, sha256 } from "./contract-index.ts";
import { readEvidenceJson, verifyConsumerProducer } from "./consumer-producer.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const sdk = "@opendesignai/shell-sdk";
const hash = "a".repeat(64);
const time = "2026-12-09T00:00:00Z";
const commit = "b".repeat(40);
const version = "1.0.0";
const identity = { version, integrity: `sha512-${"A".repeat(86)}==`, tarballSha256: hash };
const identities = { [name]: identity, [sdk]: { ...identity, tarballSha256: "d".repeat(64) } };
const bytes = (value: unknown) => Buffer.from(json(value));
const entries = Object.entries(identities).map(([pkg, details]) => {
  const basename = pkg.split("/").at(-1);
  const dependencies = pkg === sdk ? { [name]: version } : {};
  const producer = {
    version,
    manifest: `packages/${basename}/package.json`,
    exports: {},
    dependencies,
    sources: {},
    apiSnapshots: {},
    schemas: {},
  };
  const api = { "dist/index.d.ts": hash };
  const manifest = {
    version,
    packageJson: { name: pkg, version, exports: {}, dependencies },
    apiSnapshots: {},
    api,
    files: { ...api, LICENSE: hash },
  };
  return {
    pkg,
    producer,
    manifest,
    release: { ...manifest, ...details, tarball: `${basename}.tgz` },
  };
});
const source = {
  schema: 1,
  schemaSha256: hash,
  producers: Object.fromEntries(entries.map(({ pkg, producer }) => [pkg, producer])),
};
const manifest = {
  schema: 1,
  commit,
  sourceIndexSha256: sha256(json(source)),
  packages: Object.fromEntries(entries.map(({ pkg, manifest: entry }) => [pkg, entry])),
};
const index = {
  ...manifest,
  releaseManifestSha256: sha256(json(manifest)),
  sourceIndex: source,
  packages: Object.fromEntries(entries.map(({ pkg, release }) => [pkg, release])),
};
const origin = {
  commit,
  sourceIndexSha256: manifest.sourceIndexSha256,
  releaseManifestSha256: index.releaseManifestSha256,
  releaseIndexSha256: sha256(json(index)),
};
const repo = "nexu-io/od-platform";
const sourceRef = {
  repo,
  workflow: ".github/workflows/contract-candidate.yml",
  runId: 10,
  runAttempt: 1,
  jobId: 11,
};
const common = {
  schemaVersion: 1,
  deliveries: [{ nodeId: "example.contract", deliveryId: "fixture" }],
  sourceSystem: "github-actions",
  occurredAt: time,
};
const published = {
  ...origin,
  repo,
  mode: "published",
  releaseId: 13,
  indexAssetId: 14,
  npmPublishedAt: time,
};
const consumer = {
  ...common,
  sourceRef: { ...sourceRef, repo: "example/consumer", workflow: ".github/workflows/ci.yml" },
  kind: "consumer",
  sourceRecordId: `10:1:11:contracts:workbench-product:${hash}`,
  commit: "d".repeat(40),
  hostKind: "workbench",
  distributionSurface: "workbench-product",
  packageName: name,
  package: identity,
  producer: published,
  lockfileSha256: hash,
  resolvedIntegrity: identity.integrity,
  installedFilesSha256: hash,
  consumerArtifactSha256: hash,
  compatibility: [
    {
      hostId: "example",
      hostVersion: version,
      hostSha256: hash,
      serviceDigests: {},
      testReportSha256: hash,
      verdict: "pass",
    },
  ],
  testReportSha256: hash,
  gateVerdict: "pass",
};

function verify(change: Record<string, unknown> = {}) {
  return verifyConsumerProducer(
    bytes({ ...consumer, ...change }),
    { packageName: name, package: identity, producer: published },
    bytes(index),
  );
}

describe("approved consumer producer consistency", () => {
  it("accepts exact approved published identities", () => {
    expect(verify()).toEqual(consumer);
  });
  it.each([
    [{ gateVerdict: "fail" }, "Consumer gate"],
    [{ resolvedIntegrity: `sha512-${"B".repeat(86)}==` }, "locked package integrity"],
    [{ package: { ...identity, version: "2.0.0" } }, "approved producer"],
    [{ sourceRecordId: `10:1:12:contracts:workbench-product:${hash}` }, "consumer source record"],
    [{ occurredAt: "2026-02-30T00:00:00Z" }, "Invalid receipt timestamp"],
    [{ ingestedAt: "2026-12-08T00:00:00Z" }, "ingestion is out of order"],
    [
      { deliveries: [...common.deliveries, { nodeId: "example.other", deliveryId: "fixture" }] },
      "Duplicate deliveryId",
    ],
  ])("rejects consumer drift %j", (change, reason) => {
    expect(() => verify(change)).toThrow(reason);
  });
  it("rejects raw malformed UTF-8 and noncanonical approval JSON", () => {
    expect(() => readEvidenceJson(Buffer.from([34, 255, 34, 10]), "fixture")).toThrow(
      "Noncanonical",
    );
    expect(() => readEvidenceJson(Buffer.from('{"a":1,"a":1}'), "fixture")).toThrow("Noncanonical");
  });
  it("checks exact CLI arguments and canonical approval bytes", () => {
    using temporary = tempDirectory("od-consumer-cli-");
    const paths = [
      consumer,
      { packageName: name, package: identity, producer: published },
      index,
    ].map((value, n) => {
      const path = join(temporary.path, `${n}.json`);
      writeFileSync(path, bytes(value));
      return path;
    });
    const run = (...extra: string[]) =>
      execFileSync(process.execPath, ["scripts/check-consumer-receipt.ts", ...paths, ...extra], {
        stdio: "pipe",
      });
    expect(run().toString()).toContain("Producer evidence is consistent");
    expect(() => run("")).toThrow("Usage:");
    writeFileSync(paths[1]!, '{"duplicate":1,"duplicate":2}');
    expect(() => run()).toThrow("Noncanonical approved producer");
  });
  it("requires independent approval", () => {
    expect(() => verifyConsumerProducer(bytes(consumer), {}, bytes(index))).toThrow(
      "approved producer",
    );
  });
});
