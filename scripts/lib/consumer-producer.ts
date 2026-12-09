import Ajv2020 from "ajv/dist/2020.js";
import schema from "../../registry/contract-receipt.schema.json" with { type: "json" };
import { isRecord } from "../../registry/motion-delivery.ts";
import { receiptTimestamp } from "./candidate-receipt.ts";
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

  if (producer.mode !== "published")
    throw new Error("Candidate evidence verification is not enabled");
  if (candidateBytes) throw new Error("Published provenance cannot use candidate evidence");
  if (receiptTimestamp(producer.npmPublishedAt) > receiptTimestamp(receipt.occurredAt))
    throw new Error("Consumer evidence predates published version");

  return receipt;
}
