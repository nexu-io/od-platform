import { execFileSync } from "node:child_process";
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

function fixture(root: string, mode: "candidate" | "published" = "candidate") {
  const file = (filename: string, content: string) => {
    const path = join(root, filename);
    writeFileSync(path, content);
    return path;
  };
  const { consumer, approved: identity, tarball } = npmConsumptionFixture(root, name, version);
  if (mode === "published") {
    const manifestPath = join(consumer, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    writeFileSync(manifestPath, json({ ...manifest, devDependencies: { [name]: version } }));
    const lockPath = join(consumer, "package-lock.json");
    const lock = JSON.parse(readFileSync(lockPath, "utf8")) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages[""]!.devDependencies = { [name]: version };
    lock.packages[`node_modules/${name}`]!.resolved =
      `https://registry.npmjs.org/${name}/-/contracts-${version}.tgz`;
    writeFileSync(lockPath, json(lock));
  }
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
  const producer =
    mode === "candidate"
      ? {
          ...origin,
          mode,
          repo: "nexu-io/od-platform",
          artifact,
          receiptArtifact: { id: 4, sha256: "c".repeat(64) },
          candidateReceiptSha256: sha256(candidate),
        }
      : {
          ...origin,
          mode,
          repo: "nexu-io/od-platform",
          releaseId: 5,
          indexAssetId: 6,
          npmPublishedAt: time,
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
    ...verifyNpmConsumption(consumer, name, identity, mode, tarball),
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
    index,
    candidate,
    verify: () =>
      verifyConsumerBuild(
        bytes(receipt),
        approval,
        bytes(index),
        measured,
        mode === "candidate" ? candidate : undefined,
      ),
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
  it("checks approved source, chronology and actual path and matrix drift", () => {
    using temporary = tempDirectory("od-consumer-source-");
    const { verify, approval, measured } = fixture(temporary.path);
    approval.source.environment = "production";
    expect(verify).toThrow("approved Test consumer environment");
    approval.source.environment = "test";
    approval.source.startedAt = "2026-12-09T00:00:01Z";
    expect(verify).toThrow("outside successful trusted job");
    approval.source.startedAt = time;
    approval.source.completedAt = "2026-12-08T23:59:59Z";
    expect(verify).toThrow("outside successful trusted job");
    approval.source.completedAt = time;
    const commit = approval.source.commit;
    approval.source.commit = "f".repeat(40);
    expect(verify).toThrow("approved consumer commit");
    approval.source.commit = commit;
    const { root, tarball } = measured;
    measured.root = "";
    expect(verify).toThrow("Missing actual npm installation");
    measured.root = root;
    measured.tarball = "";
    expect(verify).toThrow("Missing actual npm tarball");
    measured.tarball = tarball;
    measured.compatibility.reverse();
    expect(verify()).toBeDefined();
    const row = measured.compatibility[0]!;
    row.verdict = "fail";
    expect(verify).toThrow("Matrix test did not pass");
    row.verdict = "pass";
    const host = readFileSync(row.hostArtifact);
    writeFileSync(row.hostArtifact, "drift");
    expect(verify).toThrow("approved compatibility coverage");
    writeFileSync(row.hostArtifact, host);
    writeFileSync(row.services.echo, "drift");
    expect(verify).toThrow("approved compatibility coverage");
  }, 30_000);
  it("checks exact candidate CLI and canonical trusted inputs", () => {
    using temporary = tempDirectory("od-build-cli-");
    const { receipt, approval, index, measured, candidate } = fixture(temporary.path);
    const inputs = [bytes(receipt), bytes(approval), bytes(index), bytes(measured), candidate];
    const paths = inputs.map((data, n) => {
      const path = join(temporary.path, `${n}.json`);
      writeFileSync(path, data);
      return path;
    });
    const command = "scripts/check-consumer-build.ts";
    const run = (args: string[]) =>
      execFileSync(process.execPath, [command, ...args], { stdio: "pipe" });
    expect(JSON.parse(run(paths).toString())).toEqual(receipt);
    expect(() => run([...paths, "extra"])).toThrow("Usage:");
    expect(() => run([...paths.slice(0, 4), ""])).toThrow("Usage:");
    expect(() => run(paths.slice(0, 4))).toThrow("Missing approved candidate");
    writeFileSync(paths[1]!, JSON.stringify(approval));
    expect(() => run(paths)).toThrow("Noncanonical approved build");
    writeFileSync(paths[1]!, bytes(approval));
    writeFileSync(paths[3]!, JSON.stringify(measured));
    expect(() => run(paths)).toThrow("Noncanonical build measurements");
  }, 30_000);
  it("keeps published evidence separate using synthetic published pins", () => {
    using temporary = tempDirectory("od-build-published-");
    const { verify, receipt, approval, index, measured, candidate } = fixture(
      temporary.path,
      "published",
    );
    expect(verify()).toEqual(receipt);
    expect(() =>
      verifyConsumerBuild(bytes(receipt), approval, bytes(index), measured, candidate),
    ).toThrow("Published provenance");
    writeFileSync(measured.consumerArtifact, "drift");
    expect(verify).toThrow("measured consumer artifact");
  }, 30_000);
});
