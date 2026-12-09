import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex, json, sha256 } from "./contract-index.ts";
import { buildReleaseIndex, releaseSource } from "./contract-release.ts";

const names = ["@opendesignai/contracts", "@opendesignai/shell-sdk"];

export function receiptTimestamp(value: unknown) {
  if (typeof value !== "string" || !value.endsWith("Z") || /\.\d{4,}Z$/.test(value))
    throw new Error("Expected a UTC receipt timestamp with millisecond precision or less");
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19))
    throw new Error("Invalid receipt timestamp");
  return time;
}

export function canonicalReceiptValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalReceiptValue);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonicalReceiptValue(value[key])]),
    );
  return value;
}

export function checkCandidateEvent(receipt: Record<string, unknown>) {
  const { sourceRef, deliveries } = receipt;
  if (!isRecord(sourceRef) || !Array.isArray(deliveries))
    throw new Error("Expected source and delivery identity");
  const sourceId = `${sourceRef.runId}:${sourceRef.runAttempt}:${sourceRef.jobId}`;
  assertIndex(sourceId, receipt.sourceRecordId, "candidate sourceRecordId");
  const pairs = new Map<string, unknown>();
  for (const delivery of deliveries) {
    if (!isRecord(delivery) || typeof delivery.deliveryId !== "string")
      throw new Error("Invalid delivery pair");
    if (pairs.has(delivery.deliveryId)) throw new Error("Duplicate deliveryId");
    pairs.set(delivery.deliveryId, delivery);
  }
  if (
    receiptTimestamp(receipt.mergeAt) > receiptTimestamp(receipt.occurredAt) ||
    (receipt.ingestedAt !== undefined &&
      receiptTimestamp(receipt.occurredAt) > receiptTimestamp(receipt.ingestedAt))
  )
    throw new Error("Candidate receipt timestamps are out of order");
  return [...pairs.keys()].toSorted().map((id) => pairs.get(id));
}

export function buildCandidateReceipt(
  root: string,
  source: ReturnType<typeof releaseSource>,
  manifest: unknown,
  storedIndex: unknown,
  packDirectory: string,
  metadata: unknown,
) {
  const [contracts, sdk] = names.map((name) => source.index.producers[name]!);
  assertIndex(contracts!.version, sdk!.version, "candidate shared package version");
  assertIndex(
    contracts!.version,
    sdk!.dependencies[names[0]!],
    "candidate shell SDK contracts dependency",
  );
  const index = buildReleaseIndex(root, source, manifest, names, packDirectory);
  assertIndex(index, storedIndex, "candidate contract-index.json");
  if (json(index) !== json(storedIndex))
    throw new Error("candidate contract-index.json: noncanonical key order");

  const derived = {
    schemaVersion: 1,
    kind: "candidate",
    nonpublishable: true,
    commit: index.commit,
    sourceIndexSha256: index.sourceIndexSha256,
    releaseIndexSha256: sha256(json(index)),
    releaseManifestSha256: index.releaseManifestSha256,
    packages: Object.fromEntries(
      Object.entries(index.packages).map(([name, { version, integrity, tarballSha256 }]) => [
        name,
        { version, integrity, tarballSha256 },
      ]),
    ),
  };
  if (!isRecord(metadata) || Object.keys(derived).some((key) => Object.hasOwn(metadata, key)))
    throw new Error("Candidate metadata must not supply pack-derived fields");
  const receipt: Record<string, unknown> = { ...metadata, ...derived };
  const schema: object = JSON.parse(
    readFileSync(join(root, "registry/contract-receipt.schema.json"), "utf8"),
  );
  const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
  if (!validate(receipt))
    throw new Error(`Invalid candidate receipt: ${JSON.stringify(validate.errors)}`);
  const orderedDeliveries = checkCandidateEvent(receipt);
  return canonicalReceiptValue({
    ...receipt,
    deliveries: orderedDeliveries,
    requiredCheckRunIds: (receipt.requiredCheckRunIds as number[]).toSorted((a, b) => a - b),
  });
}
