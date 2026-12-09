import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex, json, sha256 } from "./contract-index.ts";
import { buildReleaseIndex, releaseSource } from "./contract-release.ts";

const names = ["@opendesignai/contracts", "@opendesignai/shell-sdk"];

function timestamp(value: unknown) {
  if (typeof value !== "string") throw new Error("Expected a UTC receipt timestamp");
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19))
    throw new Error("Invalid receipt timestamp");
  return time;
}

function checkEvent(receipt: Record<string, unknown>) {
  const { sourceRef, deliveries } = receipt;
  if (!isRecord(sourceRef) || !Array.isArray(deliveries))
    throw new Error("Expected source and delivery identity");
  const sourceId = `${sourceRef.runId}:${sourceRef.runAttempt}:${sourceRef.jobId}`;
  assertIndex(sourceId, receipt.sourceRecordId, "candidate sourceRecordId");
  const ids = new Set<string>();
  for (const delivery of deliveries) {
    if (!isRecord(delivery) || typeof delivery.deliveryId !== "string")
      throw new Error("Invalid delivery pair");
    if (ids.has(delivery.deliveryId)) throw new Error("Duplicate deliveryId");
    ids.add(delivery.deliveryId);
  }
  if (
    timestamp(receipt.mergeAt) > timestamp(receipt.occurredAt) ||
    (receipt.ingestedAt !== undefined &&
      timestamp(receipt.occurredAt) > timestamp(receipt.ingestedAt))
  )
    throw new Error("Candidate receipt timestamps are out of order");
}

export function buildCandidateReceipt(
  root: string,
  source: ReturnType<typeof releaseSource>,
  manifest: unknown,
  storedIndex: unknown,
  packDirectory: string,
  metadata: unknown,
) {
  const index = buildReleaseIndex(root, source, manifest, names, packDirectory);
  assertIndex(index, storedIndex, "candidate contract-index.json");
  assertIndex(json(index), json(storedIndex), "candidate contract-index.json canonical bytes");
  const [contracts, sdk] = names.map((name) => index.packages[name]!);
  assertIndex(contracts!.version, sdk!.version, "candidate shared package version");
  assertIndex(
    contracts!.version,
    index.sourceIndex.producers[names[1]!]!.dependencies[names[0]!],
    "candidate shell SDK contracts dependency",
  );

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
  checkEvent(receipt);
  return receipt;
}
