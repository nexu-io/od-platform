import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalReceiptValue } from "./candidate-receipt.ts";
import { json, sha256 } from "./contract-index.ts";
import { releaseEvidenceFixture } from "./consumer-producer-fixture.ts";
import { readEvidenceJson, verifyConsumerProducer } from "./consumer-producer.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const hash = "a".repeat(64);
const time = "2026-12-09T00:00:00Z";
const version = "1.0.0";
const identity = { version, integrity: `sha512-${"A".repeat(86)}==`, tarballSha256: hash };
const bytes = (value: unknown) => Buffer.from(json(value));
const { index, origin, identities } = releaseEvidenceFixture(identity);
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
const candidate = {
  ...common,
  ...origin,
  kind: "candidate",
  sourceRef,
  sourceRecordId: "10:1:11",
  nonpublishable: true,
  mergedPr: 1,
  mergeAt: time,
  requiredCheckRunIds: [9],
  artifact: { id: 12, sha256: "c".repeat(64) },
  packages: identities,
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

const approval = (value: unknown) => ({
  packageName: name,
  package: identity,
  producer: value,
});
function verify(change: Record<string, unknown> = {}, evidence?: Buffer) {
  const producer = evidence
    ? {
        ...origin,
        repo,
        mode: "candidate",
        artifact: candidate.artifact,
        receiptArtifact: { id: 15, sha256: "f".repeat(64) },
        candidateReceiptSha256: sha256(evidence),
      }
    : published;
  return verifyConsumerProducer(
    bytes({ ...consumer, producer, ...change }),
    { packageName: name, package: identity, producer },
    bytes(index),
    evidence,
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
    const candidatePath = join(temporary.path, "candidate.json");
    writeFileSync(candidatePath, bytes(canonicalReceiptValue(candidate)));
    expect(() => run(candidatePath)).toThrow("Published provenance");
    writeFileSync(paths[1]!, '{"duplicate":1,"duplicate":2}');
    expect(() => run()).toThrow("Noncanonical approved producer");
  });
  it.each([
    [{ packages: { [name]: identity } }, "candidate package identities"],
    [{ requiredCheckRunIds: [10, 9] }, "Noncanonical candidate receipt order"],
    [{ mergeAt: "2026-12-10T00:00:00Z" }, "timestamps are out of order"],
    [{ sourceRecordId: "10:2:11" }, "candidate sourceRecordId"],
    [{ kind: "consumer" }, "Invalid candidate receipt"],
    [
      { deliveries: [{ nodeId: "example.other", deliveryId: "z" }, ...common.deliveries] },
      "Noncanonical candidate receipt order",
    ],
    [{ sourceRef: { ...sourceRef, repo: "example/other" } }, "candidate repository"],
    [{ sourceRef: { ...sourceRef, workflow: ".github/workflows/ci.yml" } }, "candidate workflow"],
    [{ commit: "d".repeat(40) }, "producer commit"],
    [{ sourceIndexSha256: "e".repeat(64) }, "producer sourceIndexSha256"],
    [{ releaseManifestSha256: "e".repeat(64) }, "producer releaseManifestSha256"],
  ])("rejects candidate drift %j", (change, reason) => {
    expect(() => verify({}, bytes(canonicalReceiptValue({ ...candidate, ...change })))).toThrow(
      reason,
    );
  });
  it("accepts canonical candidate identity and refuses uncanonical key order", () => {
    expect(verify({}, bytes(canonicalReceiptValue(candidate)))).toHaveProperty("packageName", name);
    expect(() => verify({}, bytes(candidate))).toThrow("Noncanonical candidate receipt order");
  });
  it("rejects candidate/published confusion, missing receipt and raw file hashes", () => {
    const evidence = bytes(canonicalReceiptValue(candidate));
    const verified = verify({}, evidence);
    const producer = verified.producer as Record<string, unknown>;
    expect(() =>
      verifyConsumerProducer(bytes(consumer), approval(published), bytes(index), evidence),
    ).toThrow("Published provenance");
    expect(() => verifyConsumerProducer(bytes(verified), approval(producer), bytes(index))).toThrow(
      "Missing approved candidate",
    );
    function reject(change: Record<string, unknown>, reason: string) {
      const drift = { ...producer, ...change };
      expect(() =>
        verifyConsumerProducer(
          bytes({ ...verified, producer: drift }),
          approval(drift),
          bytes(index),
          evidence,
        ),
      ).toThrow(reason);
    }
    for (const receiptArtifact of [
      { id: 15, sha256: sha256(evidence) },
      { id: candidate.artifact.id, sha256: "f".repeat(64) },
      { id: 15, sha256: candidate.artifact.sha256 },
    ])
      reject({ receiptArtifact }, "archives must be distinct");
    reject({ candidateReceiptSha256: "e".repeat(64) }, "candidate receipt digest");
    expect(() => verify({ occurredAt: "2026-12-08T00:00:00Z" }, evidence)).toThrow(
      "predates candidate",
    );
  });
  it("rejects published time, index byte and cross-package identity drift", () => {
    for (const npmPublishedAt of ["2026-12-10T00:00:00Z", "2026-02-30T00:00:00Z"]) {
      const producer = { ...published, npmPublishedAt };
      expect(() =>
        verifyConsumerProducer(bytes({ ...consumer, producer }), approval(producer), bytes(index)),
      ).toThrow(/predates published version|Invalid receipt timestamp/);
    }
    expect(() =>
      verifyConsumerProducer(
        bytes(consumer),
        approval(published),
        bytes({ ...index, commit: "e".repeat(40) }),
      ),
    ).toThrow("release index digest");
    const packageName = "@opendesignai/shell-sdk";
    const swapped = {
      ...consumer,
      packageName,
      sourceRecordId: consumer.sourceRecordId.replace("contracts", "shell-sdk"),
    };
    expect(() =>
      verifyConsumerProducer(bytes(swapped), { ...approval(published), packageName }, bytes(index)),
    ).toThrow("release index package identity");
  });
  it("rejects a raw package tarball digest presented as the candidate archive", () => {
    const artifact = { ...candidate.artifact, sha256: identity.tarballSha256 };
    const evidence = bytes(canonicalReceiptValue({ ...candidate, artifact }));
    const verified = verify({}, bytes(canonicalReceiptValue(candidate)));
    const producer = {
      ...(verified.producer as Record<string, unknown>),
      artifact,
      candidateReceiptSha256: sha256(evidence),
    };
    expect(() =>
      verifyConsumerProducer(
        bytes({ ...verified, producer }),
        approval(producer),
        bytes(index),
        evidence,
      ),
    ).toThrow("archives must be distinct");
  });
  it.each([
    ["missing", "candidate shared packages"],
    ["extra", "candidate shared packages"],
    ["version", "candidate shared versions"],
    ["edge", "candidate SDK contracts edge"],
  ] as const)("rejects internally hashed index with %s drift", (drift, reason) => {
    const fixture = releaseEvidenceFixture(identity, undefined, undefined, drift);
    const evidence = bytes(
      canonicalReceiptValue({ ...candidate, ...fixture.origin, packages: fixture.identities }),
    );
    const verified = verify({}, bytes(canonicalReceiptValue(candidate)));
    const producer = {
      ...(verified.producer as Record<string, unknown>),
      ...fixture.origin,
      candidateReceiptSha256: sha256(evidence),
    };
    expect(() =>
      verifyConsumerProducer(
        bytes({ ...verified, producer }),
        approval(producer),
        bytes(fixture.index),
        evidence,
      ),
    ).toThrow(reason);
  });
  it("requires canonical candidate bytes at the CLI", () => {
    using temporary = tempDirectory("od-candidate-cli-");
    const evidence = bytes(canonicalReceiptValue(candidate));
    const verified = verify({}, evidence);
    const inputs = [bytes(verified), bytes(approval(verified.producer)), bytes(index), evidence];
    const paths = inputs.map((data, n) => {
      const path = join(temporary.path, `${n}.json`);
      writeFileSync(path, data);
      return path;
    });
    const command = "scripts/check-consumer-receipt.ts";
    const run = (args: string[]) =>
      execFileSync(process.execPath, [command, ...args], { stdio: "pipe" });
    expect(run(paths).toString()).toContain("Producer evidence is consistent");
    expect(() => run(paths.slice(0, 3))).toThrow("Missing approved candidate");
  });
  it("requires independent approval", () => {
    expect(() => verifyConsumerProducer(bytes(consumer), {}, bytes(index))).toThrow(
      "approved producer",
    );
  });
});
