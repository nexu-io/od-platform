import { readJson } from "../../packages/contracts/src/json-read.ts";
import { isRecord } from "../../registry/motion-delivery.ts";
import { readChangeRequest } from "./feature-change.ts";
import { createTestFlagProvider, type Registration } from "../../registry/feature-evaluation.ts";
import type { createTestFeatureWriter } from "./feature-writer.ts";

type Writer = ReturnType<typeof createTestFeatureWriter>;
type Context = Parameters<ReturnType<typeof createTestFlagProvider>["resolveBooleanEvaluation"]>[2];
type Plan = {
  nodeId: string;
  deliveryId: string;
  artifactDigest: string;
  expectedValue: boolean;
  latencyBudgetMs: number;
};

function record(input: unknown) {
  const parsed = readJson(input);
  if (!parsed.ok || !isRecord(parsed.value)) throw new Error("Invalid observation input");
  return parsed.value;
}
function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}
function readPlan(input: unknown): Plan {
  const plan = record(input);
  if (
    Object.keys(plan).length !== 5 ||
    !id(plan.nodeId) ||
    plan.nodeId === "*" ||
    !id(plan.deliveryId) ||
    typeof plan.artifactDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(plan.artifactDigest) ||
    typeof plan.expectedValue !== "boolean" ||
    typeof plan.latencyBudgetMs !== "number" ||
    !Number.isSafeInteger(plan.latencyBudgetMs) ||
    plan.latencyBudgetMs < 0
  )
    throw new Error("Invalid observation plan");
  return {
    nodeId: plan.nodeId,
    deliveryId: plan.deliveryId,
    artifactDigest: plan.artifactDigest,
    expectedValue: plan.expectedValue,
    latencyBudgetMs: plan.latencyBudgetMs || 0,
  };
}

export function prepareTestObservation(
  writer: Writer,
  actor: unknown,
  proposal: unknown,
  planInput: unknown,
  contextInput: unknown,
) {
  const plan = readPlan(planInput);
  const context = record(contextInput) as unknown as Context;
  const { request } = readChangeRequest(proposal);
  if (
    !request.deliveries.some(
      (pair) => pair.nodeId === plan.nodeId && pair.deliveryId === plan.deliveryId,
    )
  )
    throw new Error("Observation delivery not approved");
  const before = writer.read();
  const action = writer.apply(actor, request);
  function observe(bytes: unknown, now: () => number) {
    const expected = action.verdict === "allowed" ? { ...action.after } : null;
    const receipt = {
      fixture: true,
      environment: "test",
      actor: action.actor,
      actionId: action.actionId,
      changeId: action.changeId,
      policyRevision: action.policyRevision,
      approvalRef: action.approvalRef,
      plan: { ...plan },
      expected,
      observed: null as Registration | null,
      decisionAt: action.time,
      attemptedAt: null as string | null,
      observedAt: null as string | null,
      elapsedMs: null as number | null,
      result: "unknown" as "unknown" | "mismatch" | "late" | "observed",
      decision: { value: false, reason: "ERROR" },
    };
    try {
      const at = now();
      if (!Number.isSafeInteger(at) || !Number.isFinite(new Date(at).getTime())) return receipt;
      receipt.attemptedAt = new Date(at).toISOString();
      const decided = action.time === null ? NaN : Date.parse(action.time);
      if (
        !expected ||
        !Number.isSafeInteger(decided) ||
        at < decided ||
        typeof bytes !== "string" ||
        before.registration.digest !== action.before.digest
      )
        return receipt;
      const previous = createTestFlagProvider(
        before.bytes,
        action.before,
        () => at,
      ).resolveBooleanEvaluation(plan.nodeId, false, context);
      const decision = createTestFlagProvider(bytes, expected, () => at).resolveBooleanEvaluation(
        plan.nodeId,
        false,
        context,
      );
      if (
        [previous.reason, decision.reason].some(
          (reason) => reason === "ERROR" || reason === "FLAG_NOT_FOUND",
        ) ||
        (!previous.value && !decision.value)
      )
        return receipt;
      receipt.observed = { ...expected };
      receipt.observedAt = receipt.attemptedAt;
      receipt.elapsedMs = at - decided;
      receipt.decision = decision;
      receipt.result =
        decision.value !== plan.expectedValue
          ? "mismatch"
          : receipt.elapsedMs > plan.latencyBudgetMs
            ? "late"
            : "observed";
    } catch {
      receipt.observed = null;
      receipt.observedAt = null;
      receipt.elapsedMs = null;
      receipt.decision = { value: false, reason: "ERROR" };
      receipt.result = "unknown";
    }
    return receipt;
  }
  return { action: structuredClone(action), observe };
}
