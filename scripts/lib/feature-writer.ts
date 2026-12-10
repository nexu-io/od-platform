import { readChangeRequest, type ChangeRequest } from "./feature-change.ts";
import { readSnapshot, type Registration } from "../../registry/feature-evaluation.ts";
import { authorizeTestChange, type FeatureWritePolicy } from "./feature-write-policy.ts";

type Source = { bytes: string; registration: Registration };
type Receipt = {
  actor: string | null;
  time: string | null;
  verdict: "allowed" | "denied";
  detail: string;
  policyRevision: string;
  approvalRef: string | null;
  actionId: string | null;
  changeId: string | null;
  rolloutId: string | null;
  reason: string | null;
  deliveries: ChangeRequest["deliveries"];
  scope: { nodeId: string; field: string; requestDigest: string } | null;
  before: Registration;
  after: Registration;
};
const knownRejections = new Set([
  "Invalid change request",
  "Invalid snapshot",
  "generation conflict",
  "invalid request",
  "guard may only reduce",
  "missing approval",
  "lifecycle prohibits expansion",
  "action already applied",
  "invalid clock",
]);

function utc(time: number) {
  const date = new Date(time);
  return Number.isFinite(time) && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function createTestFeatureWriter(
  initial: Source,
  policy: FeatureWritePolicy,
  now = Date.now,
) {
  const { revision, can, guard, approval } = policy;
  if (
    typeof revision !== "string" ||
    !revision ||
    revision.trim() !== revision ||
    ![can, guard, approval, now].every((fn) => typeof fn === "function") ||
    typeof initial.bytes !== "string"
  )
    throw new Error("Invalid write policy");
  const { digest, generation, plane } = initial.registration;
  let source: Source = { bytes: initial.bytes, registration: { digest, generation, plane } };
  readSnapshot(source.bytes, source.registration, now());
  const trustedPolicy = { revision, can, guard, approval };
  const receipts: Receipt[] = [];
  const committed = new Set<string>();
  let applying = false;
  function apply(actor: unknown, proposal: unknown) {
    const subject = typeof actor === "string" ? actor : null;
    const reentrant = applying;
    applying = true;
    try {
      const before = source;
      let next: Source | undefined;
      let time: string | null = null;
      let request: ChangeRequest | undefined;
      let scope: Receipt["scope"] = null;
      let detail = "rejected";
      try {
        if (reentrant) throw new Error("generation conflict");
        const timestamp = now();
        time = utc(timestamp);
        const parsed = readChangeRequest(proposal);
        request = parsed.request;
        scope = { nodeId: request.nodeId, field: request.field, requestDigest: parsed.digest };
        if (!time) throw new Error("invalid clock");
        if (!subject) throw new Error("invalid request");
        if (committed.has(request.actionId)) throw new Error("action already applied");
        const candidate = authorizeTestChange(
          before.bytes,
          before.registration,
          trustedPolicy,
          subject,
          request,
          timestamp,
        );
        if (source !== before || committed.has(request.actionId))
          throw new Error("generation conflict");
        next = { bytes: candidate.bytes, registration: candidate.registration };
        detail = "applied";
      } catch (error) {
        detail =
          error instanceof Error && knownRejections.has(error.message)
            ? error.message
            : "invalid change";
      }
      const receipt: Receipt = {
        actor: subject,
        time,
        verdict: next ? "allowed" : "denied",
        detail,
        policyRevision: trustedPolicy.revision,
        approvalRef: request?.approvalRef ?? null,
        actionId: request?.actionId ?? null,
        changeId: request?.changeId ?? null,
        rolloutId: request?.rolloutId ?? null,
        reason: request?.reason ?? null,
        deliveries: request?.deliveries ?? [],
        scope,
        before: { ...(next ? before : source).registration },
        after: { ...(next ?? source).registration },
      };
      const result = structuredClone(receipt);
      receipts.push(receipt);
      if (next && request) {
        source = next;
        committed.add(request.actionId);
      }
      return result;
    } finally {
      if (!reentrant) applying = false;
    }
  }
  return { apply, read: () => structuredClone(source), audit: () => structuredClone(receipts) };
}
