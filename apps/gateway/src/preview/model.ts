import { createPublicKey, verify } from "node:crypto";
import { isRecord } from "../../../../registry/motion-delivery.ts";
import { digest } from "../motion-metadata.ts";

const shaPattern = /^[a-f0-9]{40}$/u;
const hashPattern = /^[a-f0-9]{64}$/u;
const repoPattern = /^[a-z0-9-]+\/[a-z0-9-]+$/u;
const assetPattern = /^(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/u;
export const MAX_PREVIEW_BYTES = 16 * 1024 * 1024;
const MAX_TTL_MS = 72 * 60 * 60 * 1000;

export type PreviewEnvironment = "test" | "gr-a";
export type Source = { repo: string; app: string; workflowId: number; hostLabel: string };
export type Receipt = {
  environment: PreviewEnvironment;
  repo: string;
  app: string;
  pr: number;
  sha: string;
  run: number;
  workflowId: number;
  artifact: number;
  artifactHash: string;
  sourceSha: string;
  host: string;
  accessAudience: string;
  accessAppId: string;
  accessPolicyHash: string;
  testBaseDigest: string;
  issuedAt: number;
  expiresAt: number;
  graphHash: string;
  files: Record<string, string>;
};
export type SignedReceipt = { payload: string; signature: string };
export type Selection = { repo: string; pr: number; sha: string };
export type PreviewRecord = {
  signed: SignedReceipt;
  retired: string[];
  revoked: boolean;
  cleanup: string[];
};

export function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

export function readSelection(value: unknown): Selection {
  if (
    !isRecord(value) ||
    !matches(value.repo, repoPattern) ||
    !positiveInteger(value.pr) ||
    !matches(value.sha, shaPattern)
  )
    throw new Error("Invalid preview selection");
  return { repo: value.repo, pr: value.pr, sha: value.sha };
}

export function previewHost(source: Source, pr: number, domain: string) {
  return `od-pr-${source.hostLabel}-${pr}.${domain}`;
}

function readFiles(value: unknown) {
  if (!isRecord(value) || !Object.hasOwn(value, "index.html") || Object.keys(value).length > 500)
    throw new Error("Invalid preview graph");
  const files: Record<string, string> = Object.create(null);
  for (const [path, hash] of Object.entries(value)) {
    if (
      !assetPattern.test(path) ||
      path.length > 240 ||
      path.toLowerCase().endsWith(".map") ||
      !matches(hash, hashPattern)
    )
      throw new Error("Invalid preview graph file");
    files[path] = hash;
  }
  return files;
}

export function verifyReceipt(
  value: unknown,
  publicKey: string,
  sources: readonly Source[],
  domain: string,
  environment: PreviewEnvironment,
): { signed: SignedReceipt; receipt: Receipt } {
  if (
    !isRecord(value) ||
    typeof value.payload !== "string" ||
    typeof value.signature !== "string" ||
    value.payload.length > 200_000
  )
    throw new Error("Invalid preview receipt");
  const key = createPublicKey(publicKey);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !verify(null, Buffer.from(value.payload), key, Buffer.from(value.signature, "base64"))
  )
    throw new Error("Untrusted preview receipt");
  const raw: unknown = JSON.parse(value.payload);
  const selection = readSelection(raw);
  if (!isRecord(raw)) throw new Error("Invalid preview receipt");
  const source = sources.find((item) => item.repo === selection.repo);
  if (
    !source ||
    raw.environment !== environment ||
    raw.app !== source.app ||
    raw.host !== previewHost(source, selection.pr, domain) ||
    !positiveInteger(raw.run) ||
    raw.workflowId !== source.workflowId ||
    !positiveInteger(raw.artifact) ||
    !matches(raw.artifactHash, hashPattern) ||
    !matches(raw.sourceSha, shaPattern) ||
    !matches(raw.accessAudience, hashPattern) ||
    !matches(raw.accessAppId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u) ||
    !matches(raw.accessPolicyHash, hashPattern) ||
    !matches(raw.testBaseDigest, hashPattern) ||
    !positiveInteger(raw.issuedAt) ||
    !positiveInteger(raw.expiresAt) ||
    !matches(raw.graphHash, hashPattern)
  )
    throw new Error("Invalid preview receipt binding");
  const files = readFiles(raw.files);
  if (
    digest(
      JSON.stringify(Object.entries(files).toSorted(([a], [b]) => (a < b ? -1 : a === b ? 0 : 1))),
    ) !== raw.graphHash
  )
    throw new Error("Invalid preview graph hash");
  return {
    signed: { payload: value.payload, signature: value.signature },
    receipt: {
      ...selection,
      environment,
      app: source.app,
      host: raw.host,
      run: raw.run,
      workflowId: source.workflowId,
      artifact: raw.artifact,
      artifactHash: raw.artifactHash,
      sourceSha: raw.sourceSha,
      accessAudience: raw.accessAudience,
      accessAppId: raw.accessAppId,
      accessPolicyHash: raw.accessPolicyHash,
      testBaseDigest: raw.testBaseDigest,
      issuedAt: raw.issuedAt,
      expiresAt: raw.expiresAt,
      graphHash: raw.graphHash,
      files,
    },
  };
}

export function checkExpiry(receipt: Receipt, now: number) {
  if (
    receipt.issuedAt > now + 30_000 ||
    receipt.expiresAt <= now ||
    receipt.expiresAt <= receipt.issuedAt ||
    receipt.expiresAt > receipt.issuedAt + MAX_TTL_MS
  )
    throw new Error("Invalid preview expiry");
}

export function validateBundle(value: unknown, receipt: Receipt): Map<string, Buffer> {
  if (!isRecord(value) || Object.keys(value).length !== Object.keys(receipt.files).length)
    throw new Error("Invalid preview bundle");
  const bundle = new Map<string, Buffer>();
  let total = 0;
  for (const [path, hash] of Object.entries(receipt.files)) {
    const encoded = value[path];
    if (typeof encoded !== "string") throw new Error("Missing preview file");
    const bytes = Buffer.from(encoded, "base64");
    total += bytes.length;
    if (total > MAX_PREVIEW_BYTES || digest(bytes) !== hash)
      throw new Error("Invalid preview file digest or size");
    bundle.set(path, bytes);
  }
  return bundle;
}
