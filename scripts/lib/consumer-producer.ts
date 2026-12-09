import Ajv2020 from "ajv/dist/2020.js";
import schema from "../../registry/contract-receipt.schema.json" with { type: "json" };
import { isRecord } from "../../registry/motion-delivery.ts";
import {
  canonicalReceiptValue,
  checkCandidateEvent,
  receiptTimestamp,
} from "./candidate-receipt.ts";
import { assertIndex, json, sha256 } from "./contract-index.ts";
import { findReleaseIndex } from "./contract-release.ts";

const ajv = new Ajv2020({ strict: true, allErrors: true });
const validate = ajv.compile(schema);

export function readEvidenceJson(bytes: Buffer, label: string): unknown {
  const value: unknown = JSON.parse(bytes.toString());
  if (!bytes.equals(Buffer.from(json(value)))) throw new Error(`Noncanonical ${label} JSON bytes`);
  return value;
}

function readReceipt(bytes: Buffer, kind: string) {
  const value = readEvidenceJson(bytes, kind);
  if (!isRecord(value) || value.kind !== kind || !validate(value))
    throw new Error(`Invalid ${kind} receipt`);
  if (
    value.ingestedAt !== undefined &&
    receiptTimestamp(value.ingestedAt) < receiptTimestamp(value.occurredAt)
  )
    throw new Error("Receipt ingestion is out of order");
  receiptTimestamp(value.occurredAt);
  const pairs = value.deliveries as { deliveryId: string }[];
  if (new Set(pairs.map(({ deliveryId }) => deliveryId)).size !== pairs.length)
    throw new Error("Duplicate deliveryId");
  return value;
}

function record(value: unknown, label: string) {
  if (!isRecord(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function compareProducerFields(
  producer: Record<string, unknown>,
  evidence: Record<string, unknown>,
) {
  for (const key of ["commit", "sourceIndexSha256", "releaseManifestSha256"])
    assertIndex(producer[key], evidence[key], `producer ${key}`);
}

function packageIdentity(pkg: Record<string, unknown>) {
  const { version, integrity, tarballSha256 } = pkg;
  return { version, integrity, tarballSha256 };
}

export function verifyConsumerProducer(
  receiptBytes: Buffer,
  approved: unknown,
  indexBytes: Buffer,
  candidateBytes?: Buffer,
) {
  const receipt = readReceipt(receiptBytes, "consumer");
  if (receipt.gateVerdict !== "pass") throw new Error("Consumer gate has not passed");
  const { packageName, package: identity, producer: reference } = receipt;
  const pkg = record(identity, "consumer package");
  const producer = record(reference, "consumer producer reference");
  assertIndex(approved, { packageName, package: pkg, producer }, "approved producer");
  assertIndex(pkg.integrity, receipt.resolvedIntegrity, "locked package integrity");
  assertIndex(producer.releaseIndexSha256, sha256(indexBytes), "release index digest");
  const index = findReleaseIndex(String(producer.commit), String(pkg.integrity), [
    readEvidenceJson(indexBytes, "release index"),
  ]);
  compareProducerFields(producer, index);
  const packages = record(index.packages, "release index packages");
  const entry = record(packages[String(packageName)], "release index package");
  assertIndex(pkg, packageIdentity(entry), "release index package identity");
  const source = record(receipt.sourceRef, "consumer source");
  assertIndex(
    `${source.runId}:${source.runAttempt}:${source.jobId}:${String(packageName).split("/").at(-1)}:${receipt.distributionSurface}:${receipt.consumerArtifactSha256}`,
    receipt.sourceRecordId,
    "consumer source record",
  );

  if (producer.mode === "candidate") {
    if (!candidateBytes) throw new Error("Missing approved candidate receipt bytes");
    assertIndex(
      producer.candidateReceiptSha256,
      sha256(candidateBytes),
      "candidate receipt digest",
    );
    const candidate = readReceipt(candidateBytes, "candidate");
    const ordered = {
      ...candidate,
      requiredCheckRunIds: (candidate.requiredCheckRunIds as number[]).toSorted((a, b) => a - b),
      deliveries: checkCandidateEvent(candidate),
    };
    if (!candidateBytes.equals(Buffer.from(json(canonicalReceiptValue(ordered)))))
      throw new Error("Noncanonical candidate receipt order");
    if (receiptTimestamp(candidate.occurredAt) > receiptTimestamp(receipt.occurredAt))
      throw new Error("Consumer evidence predates candidate");
    const origin = record(candidate.sourceRef, "candidate source");
    assertIndex(producer.repo, origin.repo, "candidate repository");
    assertIndex(".github/workflows/contract-candidate.yml", origin.workflow, "candidate workflow");
    compareProducerFields(producer, candidate);
    assertIndex(
      producer.releaseIndexSha256,
      candidate.releaseIndexSha256,
      "candidate release index",
    );
    assertIndex(producer.artifact, candidate.artifact, "candidate archive");
    const identities = Object.fromEntries(
      Object.entries(packages).map(([name, item]) => [
        name,
        packageIdentity(record(item, "index package")),
      ]),
    );
    assertIndex(
      ["@opendesignai/contracts", "@opendesignai/shell-sdk"],
      Object.keys(identities).toSorted(),
      "candidate shared packages",
    );
    const contracts = "@opendesignai/contracts";
    const sdk = "@opendesignai/shell-sdk";
    assertIndex(
      identities[contracts]!.version,
      identities[sdk]!.version,
      "candidate shared versions",
    );
    const graph = record(record(index.sourceIndex, "source index").producers, "producer graph");
    const dependencies = record(
      record(graph[sdk], "shell SDK producer").dependencies,
      "SDK dependencies",
    );
    assertIndex(
      identities[contracts]!.version,
      dependencies[contracts],
      "candidate SDK contracts edge",
    );
    assertIndex(identities, candidate.packages, "candidate package identities");
    const pack = record(producer.artifact, "candidate pack archive");
    const evidence = record(producer.receiptArtifact, "candidate receipt archive");
    if (
      pack.id === evidence.id ||
      pack.sha256 === evidence.sha256 ||
      evidence.sha256 === producer.candidateReceiptSha256 ||
      Object.values(identities).some((item) => item.tarballSha256 === pack.sha256)
    )
      throw new Error("Candidate pack and receipt archives must be distinct");
  } else {
    if (candidateBytes) throw new Error("Published provenance cannot use candidate evidence");
    if (receiptTimestamp(producer.npmPublishedAt) > receiptTimestamp(receipt.occurredAt))
      throw new Error("Consumer evidence predates published version");
  }

  return receipt;
}
