import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

const schema: object = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../registry/contract-receipt.schema.json"), "utf8"),
);
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const sha256 = "a".repeat(64);
const timestamp = "2026-12-09T00:00:00Z";
const delivery = { nodeId: "example.contract", deliveryId: "fixture-1" };
const pkg = {
  version: "0.1.0-alpha.2",
  integrity: `sha512-${"A".repeat(86)}==`,
  tarballSha256: sha256,
};
const candidate = {
  schemaVersion: 1,
  kind: "candidate",
  nonpublishable: true,
  deliveries: [delivery],
  sourceSystem: "github-actions",
  sourceRecordId: "12:1:34",
  sourceRef: {
    repo: "example/platform",
    workflow: ".github/workflows/candidate.yml",
    runId: 12,
    runAttempt: 1,
    jobId: 34,
  },
  occurredAt: timestamp,
  commit: "b".repeat(40),
  mergedPr: 2,
  mergeAt: timestamp,
  requiredCheckRunIds: [11],
  sourceIndexSha256: sha256,
  releaseIndexSha256: sha256,
  releaseManifestSha256: sha256,
  artifact: { id: 45, sha256 },
  packages: { "@opendesignai/contracts": pkg },
};

describe("candidate contract receipt schema", () => {
  it("accepts a versioned internal receipt", () => {
    expect(validate(candidate)).toBe(true);
    expect(
      validate({
        ...candidate,
        deliveries: [delivery, { nodeId: "example.other", deliveryId: "fixture-2" }],
        packages: {
          ...candidate.packages,
          "@opendesignai/shell-sdk": { ...pkg, version: "1.0.0" },
        },
        occurredAt: "2026-12-09T00:00:00.123Z",
        ingestedAt: "2026-12-09T00:01:00Z",
        requiredCheckRunIds: [11, 12],
      }),
    ).toBe(true);
  });

  it.each(Object.keys(candidate))("requires %s", (field) => {
    const incomplete = Object.fromEntries(
      Object.entries(candidate).filter(([key]) => key !== field),
    );
    expect(validate(incomplete)).toBe(false);
  });

  it.each([
    { schemaVersion: 2 },
    { kind: "published" },
    { nonpublishable: false },
    { deliveries: [] },
    { deliveries: [delivery, delivery] },
    { deliveries: [{ ...delivery, nodeId: "" }] },
    { commit: "main" },
    { artifact: { id: 0, sha256 } },
    { sourceRef: { ...candidate.sourceRef, runAttempt: 0 } },
    { sourceSystem: "unknown" },
    { sourceRecordId: "12" },
    { sourceRef: { ...candidate.sourceRef, repo: "example/.." } },
    { sourceRef: { ...candidate.sourceRef, repo: "../.." } },
    { sourceRef: { ...candidate.sourceRef, workflow: ".github/workflows/..yml" } },
    { sourceRef: { ...candidate.sourceRef, unexpected: true } },
    { occurredAt: "2026-99-09T00:00:00Z" },
    { occurredAt: "2026-12-09T25:00:00Z" },
    { occurredAt: "2026-12-09T00:00:00+01:00" },
    { requiredCheckRunIds: [] },
    { requiredCheckRunIds: [11, 11] },
    { artifact: { id: 1.1, sha256 } },
    { artifact: { id: Number.MAX_SAFE_INTEGER + 1, sha256 } },
    { artifact: { ...candidate.artifact, unexpected: true } },
    { deliveries: [{ ...delivery, unexpected: true }] },
    { packages: { "@example/package": pkg } },
    { packages: { "@opendesignai/contracts": { ...pkg, version: "0.1.0-alpha.01" } } },
    { packages: {} },
    { packages: { "@opendesignai/contracts": { ...pkg, version: "^0.1.0" } } },
    { packages: { "@opendesignai/contracts": { ...pkg, integrity: "sha512-invalid" } } },
    { packages: { "@opendesignai/contracts": { ...pkg, secret: "unknown" } } },
    { unexpectedField: true },
  ])("rejects invalid receipt fields: %j", (change) => {
    expect(validate({ ...candidate, ...change })).toBe(false);
  });
});

const consumer = {
  schemaVersion: 1,
  kind: "consumer",
  deliveries: [delivery],
  sourceSystem: "github-actions",
  sourceRecordId: `13:1:36:contracts:inline-iife:${sha256}`,
  sourceRef: { ...candidate.sourceRef, repo: "example/consumer", runId: 13, jobId: 36 },
  occurredAt: timestamp,
  ingestedAt: timestamp,
  commit: "c".repeat(40),
  pr: 3,
  hostKind: "runtime",
  distributionSurface: "inline-iife",
  packageName: "@opendesignai/contracts",
  package: pkg,
  producer: {
    mode: "candidate",
    repo: "nexu-io/od-platform",
    commit: candidate.commit,
    sourceIndexSha256: sha256,
    releaseIndexSha256: sha256,
    releaseManifestSha256: sha256,
    artifact: candidate.artifact,
    receiptArtifact: { id: 46, sha256 },
    candidateReceiptSha256: sha256,
  },
  lockfileSha256: sha256,
  resolvedIntegrity: pkg.integrity,
  installedFilesSha256: sha256,
  consumerArtifactSha256: sha256,
  compatibility: [
    {
      hostId: "example.runtime",
      hostVersion: "1.0.0",
      hostSha256: sha256,
      serviceDigests: { example: sha256 },
      testReportSha256: sha256,
      verdict: "pass",
    },
  ],
  testReportSha256: sha256,
  gateVerdict: "pass",
};
const published = {
  mode: "published",
  repo: "nexu-io/od-platform",
  commit: candidate.commit,
  sourceIndexSha256: sha256,
  releaseIndexSha256: sha256,
  releaseManifestSha256: sha256,
  releaseId: 47,
  indexAssetId: 48,
  npmPublishedAt: timestamp,
};

describe("consumer contract receipt schema", () => {
  it("distinguishes candidate and published producer sources", () => {
    expect(validate(consumer)).toBe(true);
    expect(validate({ ...consumer, producer: published })).toBe(true);
    expect(
      validate({
        ...consumer,
        distributionSurface: "npm-sdk",
        sourceRecordId: `13:1:36:contracts:npm-sdk:${sha256}`,
      }),
    ).toBe(true);
    expect(
      validate({
        ...consumer,
        hostKind: "workbench",
        distributionSurface: "workbench-product",
        sourceRecordId: `13:1:36:contracts:workbench-product:${sha256}`,
      }),
    ).toBe(true);
    expect(validate({ ...consumer, gateVerdict: "indeterminate" })).toBe(true);
    const withoutPr = Object.fromEntries(Object.entries(consumer).filter(([key]) => key !== "pr"));
    expect(validate(withoutPr)).toBe(true);
  });

  it.each([
    { producer: { ...consumer.producer, mode: "published" } },
    { producer: { ...published, artifact: candidate.artifact } },
    { producer: { ...consumer.producer, receiptArtifact: undefined } },
    { producer: { ...consumer.producer, releaseId: 47 } },
    { producer: { ...published, npmPublishedAt: undefined } },
    { producer: { ...consumer.producer, candidateReceiptSha256: undefined } },
    { producer: { ...published, repo: "example/other" } },
    { hostKind: "workbench" },
    { distributionSurface: "workbench-product" },
    { sourceRecordId: "13:1:36" },
    { packageName: "contracts" },
    { deliveries: [{ ...delivery, nodeId: "Example" }] },
    { nonpublishable: true },
    { package: undefined },
    { producer: { ...published, mode: "unknown" } },
    { lockfileSha256: undefined },
    { installedFilesSha256: "" },
    { resolvedIntegrity: "alpha" },
    { compatibility: [] },
    { compatibility: [consumer.compatibility[0], consumer.compatibility[0]] },
    { compatibility: [{ ...consumer.compatibility[0], verdict: "fail" }] },
    { compatibility: [{ ...consumer.compatibility[0], verdict: "indeterminate" }] },
    { compatibility: [{ ...consumer.compatibility[0], hostId: undefined }] },
    { compatibility: [{ ...consumer.compatibility[0], unexpected: true }] },
    { compatibility: [{ ...consumer.compatibility[0], hostSha256: "main" }] },
    { gateVerdict: "success" },
    { consumerArtifactSha256: "latest" },
    { unexpectedField: true },
  ])("rejects incomplete or ambiguous consumption evidence: %j", (change) => {
    expect(validate({ ...consumer, ...change })).toBe(false);
  });
});
