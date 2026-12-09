import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalReceiptValue } from "./candidate-receipt.ts";
import { verifyConsumerBuild } from "./consumer-build.ts";
import { json, sha256 } from "./contract-index.ts";
import { releaseEvidenceFixture } from "./consumer-producer-fixture.ts";
import { inspectPackedPackage } from "./contract-release.ts";
import { npmConsumptionFixture } from "./npm-consumption-fixture.ts";
import { verifyNpmConsumption } from "./npm-consumption.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const version = "1.0.0";
const time = "2026-12-09T00:00:00Z";
const bytes = (value: unknown) => Buffer.from(json(value));

function fixture(root: string) {
  const file = (filename: string, content: string) => {
    const path = join(root, filename);
    writeFileSync(path, content);
    return path;
  };
  const { consumer, approved: identity, tarball } = npmConsumptionFixture(root, name, version);
  const packed = inspectPackedPackage(tarball, name);
  const { index, origin, identities } = releaseEvidenceFixture(
    identity,
    packed.manifest,
    packed.files,
  );
  const sourceRef = {
    repo: "example/consumer",
    workflow: ".github/workflows/ci.yml",
    runId: 1,
    runAttempt: 1,
    jobId: 2,
  };
  const deliveries = [{ nodeId: "example.contract", deliveryId: "fixture" }];
  const common = { schemaVersion: 1, deliveries, sourceSystem: "github-actions", occurredAt: time };
  const artifact = { id: 3, sha256: "a".repeat(64) };
  const candidate = bytes(
    canonicalReceiptValue({
      ...common,
      ...origin,
      kind: "candidate",
      sourceRef: {
        ...sourceRef,
        repo: "nexu-io/od-platform",
        workflow: ".github/workflows/contract-candidate.yml",
      },
      sourceRecordId: "1:1:2",
      nonpublishable: true,
      mergedPr: 1,
      mergeAt: time,
      requiredCheckRunIds: [2],
      artifact,
      packages: identities,
    }),
  );
  const producer = {
    ...origin,
    mode: "candidate",
    repo: "nexu-io/od-platform",
    artifact,
    receiptArtifact: { id: 4, sha256: "c".repeat(64) },
    candidateReceiptSha256: sha256(candidate),
  };
  const source = {
    sourceRef,
    commit: "d".repeat(40),
    hostKind: "workbench",
    distributionSurface: "workbench-product",
    deliveries,
  };
  const testReport = file("test.log", "fixture test pass");
  const consumerArtifact = file("build.js", "fixture");
  const artifactDigest = sha256(readFileSync(consumerArtifact));
  const service = file("service.json", "fixture service manifest");
  const report = sha256(readFileSync(testReport));
  const rows = ["1.0.0", "2.0.0"].map((hostVersion) => ({
    hostId: "shell",
    hostVersion,
    hostArtifact: file(`host-${hostVersion}.js`, hostVersion),
    services: { echo: service },
    testReport,
    verdict: "pass",
  }));
  const matrix = rows.map((row) => ({
    hostId: row.hostId,
    hostVersion: row.hostVersion,
    hostSha256: sha256(readFileSync(row.hostArtifact)),
    serviceDigests: { echo: sha256(readFileSync(service)) },
  }));
  const compatibility = matrix.map((row) => ({
    ...row,
    testReportSha256: report,
    verdict: "pass",
  }));
  const receipt = {
    ...common,
    ...source,
    kind: "consumer",
    sourceRecordId: `1:1:2:contracts:workbench-product:${artifactDigest}`,
    packageName: name,
    package: identity,
    producer,
    ...verifyNpmConsumption(consumer, name, identity, "candidate", tarball),
    consumerArtifactSha256: artifactDigest,
    compatibility,
    testReportSha256: report,
    gateVerdict: "pass",
  };
  const approval = {
    producer: { packageName: name, package: identity, producer },
    source: {
      ...source,
      environment: "test",
      conclusion: "success",
      startedAt: time,
      completedAt: time,
    },
    compatibility: matrix,
  };
  const measured = {
    root: consumer,
    tarball,
    consumerArtifact,
    testReport,
    environment: "test",
    compatibility: rows,
  };
  return {
    receipt,
    approval,
    measured,
    verify: () => verifyConsumerBuild(bytes(receipt), approval, bytes(index), measured, candidate),
  };
}

describe("consumer build evidence", () => {
  it("checks measured bytes from isolated npm and every approved evidence dimension", () => {
    using temporary = tempDirectory("od-consumer-build-");
    const { verify, receipt, approval, measured } = fixture(temporary.path);
    expect(verify()).toEqual(receipt);
    measured.environment = "production";
    expect(verify).toThrow("approved Test consumer environment");
    measured.environment = "test";
    approval.source.conclusion = "failure";
    expect(verify).toThrow("outside successful trusted job");
    approval.source.conclusion = "success";
    measured.compatibility[0]!.hostVersion = "3.0.0";
    expect(verify).toThrow("approved compatibility coverage");
    measured.compatibility[0]!.hostVersion = "1.0.0";
    measured.compatibility.push(measured.compatibility[0]!);
    expect(verify).toThrow("Duplicate evidence identity");
    measured.compatibility.pop();
    receipt.sourceRecordId = receipt.sourceRecordId.replace("contracts", "shell-sdk");
    expect(verify).toThrow("consumer source record");
    receipt.sourceRecordId = receipt.sourceRecordId.replace("shell-sdk", "contracts");
    writeFileSync(measured.testReport, "drift");
    expect(verify).toThrow("measured test report");
    writeFileSync(measured.consumerArtifact, "drift");
    expect(verify).toThrow("measured consumer artifact");
  }, 30_000);
});
