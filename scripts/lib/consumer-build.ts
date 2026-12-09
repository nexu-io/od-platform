import { readFileSync } from "node:fs";
import { isRecord } from "../../registry/motion-delivery.ts";
import { receiptTimestamp } from "./candidate-receipt.ts";
import { assertIndex, sha256 } from "./contract-index.ts";
import { verifyConsumerProducer } from "./consumer-producer.ts";
import { verifyNpmConsumption } from "./npm-consumption.ts";

function record(value: unknown, label: string) {
  if (!isRecord(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function records(value: unknown, label: string) {
  if (!Array.isArray(value) || !value.length) throw new Error(`Missing ${label}`);
  return value.map((entry: unknown) => record(entry, label));
}

function digest(path: unknown) {
  if (typeof path !== "string" || !path) throw new Error("Missing evidence file");
  return sha256(readFileSync(path));
}

function uniqueKeys(
  rows: Record<string, unknown>[],
  key: (row: Record<string, unknown>) => string,
) {
  if (new Set(rows.map(key)).size !== rows.length) throw new Error("Duplicate evidence identity");
}

function matrixKey(row: Record<string, unknown>) {
  return JSON.stringify([row.hostId, row.hostVersion]);
}

function matrixOrder(a: Record<string, unknown>, b: Record<string, unknown>) {
  return matrixKey(a).localeCompare(matrixKey(b));
}

function matrixRow(row: Record<string, unknown>) {
  const services = record(row.services, "service evidence");
  if (row.verdict !== "pass") throw new Error("Matrix test did not pass");
  return {
    hostId: row.hostId,
    hostVersion: row.hostVersion,
    hostSha256: digest(row.hostArtifact),
    serviceDigests: Object.fromEntries(
      Object.entries(services).map(([id, path]) => [id, digest(path)]),
    ),
    testReportSha256: digest(row.testReport),
    verdict: row.verdict,
  };
}

export function verifyConsumerBuild(
  receiptBytes: Buffer,
  approved: unknown,
  indexBytes: Buffer,
  measured: unknown,
  candidateBytes?: Buffer,
) {
  const approval = record(approved, "consumer build approval");
  const receipt = verifyConsumerProducer(
    receiptBytes,
    approval.producer,
    indexBytes,
    candidateBytes,
  );
  const source = record(approval.source, "trusted consumer source");
  const actual = record(measured, "consumer build measurements");
  if (source.environment !== "test" || actual.environment !== source.environment)
    throw new Error("Expected approved Test consumer environment");
  for (const key of ["sourceRef", "commit", "pr", "hostKind", "distributionSurface", "deliveries"])
    assertIndex(source[key], receipt[key], `approved consumer ${key}`);
  const occurred = receiptTimestamp(receipt.occurredAt);
  if (
    occurred < receiptTimestamp(source.startedAt) ||
    occurred > receiptTimestamp(source.completedAt) ||
    source.conclusion !== "success"
  )
    throw new Error("Consumer evidence outside successful trusted job");
  const producer = record(receipt.producer, "producer");
  const name = String(receipt.packageName);
  const artifact = digest(actual.consumerArtifact);
  assertIndex(artifact, receipt.consumerArtifactSha256, "measured consumer artifact");
  assertIndex(digest(actual.testReport), receipt.testReportSha256, "measured test report");
  if (typeof actual.root !== "string" || typeof actual.tarball !== "string")
    throw new Error("Missing actual npm installation or tarball");
  const dependency = verifyNpmConsumption(
    actual.root,
    name,
    receipt.package,
    producer.mode,
    actual.tarball,
  );
  for (const key of Object.keys(dependency) as (keyof typeof dependency)[])
    assertIndex(dependency[key], receipt[key], `measured ${key}`);
  const rows = records(actual.compatibility, "executed compatibility matrix").map(matrixRow);
  uniqueKeys(rows, matrixKey);
  const permitted = records(approval.compatibility, "approved compatibility matrix");
  uniqueKeys(permitted, matrixKey);
  const identities = rows.map(
    ({ testReportSha256: _report, verdict: _verdict, ...identity }) => identity,
  );
  assertIndex(
    permitted.toSorted(matrixOrder),
    identities.toSorted(matrixOrder),
    "approved compatibility coverage",
  );
  assertIndex(
    rows.toSorted(matrixOrder),
    records(receipt.compatibility, "consumer compatibility").toSorted(matrixOrder),
    "executed compatibility evidence",
  );
  return receipt;
}
