import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import graph from "../../registry/contract-index.json" with { type: "json" };
import { verifyConsumerBuild } from "./consumer-build.ts";
import { json, sha256 } from "./contract-index.ts";
import { npmConsumptionFixture } from "./npm-consumption-fixture.ts";
import { verifyNpmConsumption } from "./npm-consumption.ts";
import { tempDirectory } from "./temp-directory.ts";

const name = "@opendesignai/contracts";
const version = graph.producers[name].version;
const time = "2026-12-09T00:00:00Z";
const bytes = (value: unknown) => Buffer.from(json(value));

function fixture(root: string) {
  const file = (filename: string, content: string) => {
    const path = join(root, filename);
    writeFileSync(path, content);
    return path;
  };
  const { consumer, approved: identity, tarball } = npmConsumptionFixture(root, name, version);
  const entry = { version, api: {}, apiSnapshots: {}, packageJson: {}, files: {} };
  const manifest = {
    schema: 1,
    commit: "b".repeat(40),
    sourceIndexSha256: sha256(json(graph)),
    packages: { [name]: entry },
  };
  const index = {
    ...manifest,
    releaseManifestSha256: sha256(json(manifest)),
    sourceIndex: graph,
    packages: { [name]: { ...entry, ...identity, tarball: "contracts.tgz" } },
  };
  const origin = {
    commit: manifest.commit,
    sourceIndexSha256: manifest.sourceIndexSha256,
    releaseManifestSha256: index.releaseManifestSha256,
    releaseIndexSha256: sha256(json(index)),
  };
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
  const candidate = bytes({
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
    packages: { [name]: identity },
  });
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
  const host = { hostId: "shell", hostVersion: "1.0.0" };
  const matrix = { ...host, hostSha256: artifactDigest, serviceDigests: {} };
  const report = sha256(readFileSync(testReport));
  const compatibility = [{ ...matrix, testReportSha256: report, verdict: "pass" }];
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
    source: { ...source, conclusion: "success", startedAt: time, completedAt: time },
    compatibility: [matrix],
  };
  const measured = {
    root: consumer,
    tarball,
    consumerArtifact,
    testReport,
    compatibility: [
      { ...host, hostArtifact: consumerArtifact, services: {}, testReport, verdict: "pass" },
    ],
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
    approval.source.conclusion = "failure";
    expect(verify).toThrow("outside successful trusted job");
    approval.source.conclusion = "success";
    measured.compatibility[0]!.hostVersion = "2.0.0";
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
