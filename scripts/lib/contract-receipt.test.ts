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
