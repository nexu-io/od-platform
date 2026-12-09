import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { context, fixture, key, registered, time } from "../fixtures/feature-evaluation.ts";
import { readChangeRequest } from "./feature-change.ts";
import type { FeatureWritePolicy } from "./feature-write-policy.ts";
import { prepareTestObservation } from "./feature-observation.ts";
import { createTestFeatureWriter } from "./feature-writer.ts";

function scenario(plane: "runtime" | "workbench" = "runtime", nodeId = key, enable = false) {
  const snapshot = fixture(plane);
  if (enable) snapshot.flags[key] = false;
  const { bytes, registration } = registered(snapshot);
  let approval: ReturnType<FeatureWritePolicy["approval"]>;
  const writer = createTestFeatureWriter(
    { bytes, registration },
    {
      revision: "fixture-policy",
      can: (actor, target, role) =>
        actor === `${plane}-${role}` && target.level === 1 && target.plane === plane,
      approval: (ref) => (ref === "fixture-owner" ? approval : undefined),
      guard: (actor, target) =>
        actor === `${plane}-guard` && target.level === 1 && target.plane === plane
          ? "fixture-guard"
          : undefined,
    },
    () => time,
  );
  const plan = {
    nodeId,
    deliveryId: "delivery-1",
    artifactDigest: createHash("sha256").update("fixture artifact").digest("hex"),
    expectedValue: enable,
    latencyBudgetMs: 1000,
  };
  const request = {
    nodeId: enable ? nodeId : "example",
    field: enable ? "flag" : "kill",
    value: true,
    expectedGeneration: 1,
    policyRevision: "fixture-policy",
    approvalRef: enable ? "fixture-owner" : "fixture-guard",
    actionId: "action-1",
    changeId: "change-1",
    rolloutId: "rollout-1",
    reason: "fixture",
    deliveries: [{ nodeId, deliveryId: plan.deliveryId }],
  };
  if (enable)
    approval = {
      actor: `${plane}-edit`,
      approver: `${plane}-approve`,
      beforeDigest: registration.digest,
      requestDigest: readChangeRequest(request).digest,
    };
  const prepare = (
    ctx: unknown = { ...context, plane },
    p: unknown = plan,
    actor: unknown = enable ? `${plane}-edit` : `${plane}-guard`,
  ) => prepareTestObservation(writer, actor, request, p, ctx);
  return { writer, plan, prepare, old: bytes };
}

const now = () => time + 120;
const unknown = {
  result: "unknown",
  observed: null,
  observedAt: null,
  elapsedMs: null,
  decision: { value: false, reason: "ERROR" },
};

it.each(["runtime", "workbench"] as const)(
  "records %s replica observation distinct from approval",
  (plane) => {
    const { writer, plan, prepare } = scenario(plane);
    const { action, observe } = prepare();
    expect(action.verdict).toBe("allowed");
    const receipt = observe(writer.read().bytes, now);
    expect(receipt).toMatchObject({
      fixture: true,
      environment: "test",
      plan,
      expected: action.after,
      observed: action.after,
      actionId: action.actionId,
      actor: action.actor,
      policyRevision: action.policyRevision,
      approvalRef: action.approvalRef,
      decisionAt: action.time,
      observedAt: new Date(time + 120).toISOString(),
      elapsedMs: 120,
      result: "observed",
      decision: { value: false, reason: "DISABLED" },
    });
    action.after.generation = 999;
    expect(observe(writer.read().bytes, now).observed).toEqual(receipt.observed);
  },
);

it("distinguishes late, stale, missing and expired observations", () => {
  const { writer, prepare, old } = scenario();
  const { observe } = prepare();
  const current = writer.read().bytes;
  expect(observe(current, () => time + 1000).result).toBe("observed");
  expect(observe(current, () => time + 1001).result).toBe("late");
  for (const bytes of [undefined, old]) expect(observe(bytes, now)).toMatchObject(unknown);
  for (const clock of [() => time - 1, () => time + 1.5, () => NaN, () => time + 60_000])
    expect(observe(current, clock)).toMatchObject(unknown);
});

it("requires the approved delivery and valid prebound plan, and never accepts denied action", () => {
  const { writer, plan, prepare } = scenario();
  for (const input of [
    null,
    { ...plan, expectedValue: undefined },
    { ...plan, deliveryId: "other" },
    { ...plan, artifactDigest: "bad" },
  ])
    expect(() => prepare(context, input)).toThrow(/Invalid observation|Observation delivery/);
  expect(writer.read().registration.generation).toBe(1);
  const denied = prepare(context, plan, "unapproved");
  expect(denied.action.verdict).toBe("denied");
  expect(denied.observe(writer.read().bytes, now)).toMatchObject(unknown);
  const mismatch = prepare(context, { ...plan, expectedValue: true });
  expect(mismatch.observe(writer.read().bytes, now).result).toBe("mismatch");
});

it("never treats an ineligible context or grouping node as an observed kill", () => {
  for (const ctx of [
    { ...context, plane: "workbench" },
    { ...context, productEnabled: false },
    { ...context, coarseFlags: {} },
    { ...context, capabilities: null },
    { ...context, capabilities: ["cloudSave@2"] },
    { ...context, identity: { ...context.identity, accountId: " " } },
    { ...context, identity: { ...context.identity, work: {} } },
    { ...context, identity: { accountId: "qa-1" } },
  ]) {
    const { writer, prepare } = scenario();
    expect(prepare(ctx).observe(writer.read().bytes, now)).toMatchObject(unknown);
  }
  const group = scenario("runtime", "example.save");
  expect(group.prepare().observe(group.writer.read().bytes, now)).toMatchObject(unknown);
});

it("observes the independently approved default-off enablement", () => {
  const { writer, prepare } = scenario("runtime", key, true);
  const { action, observe } = prepare();
  expect(action.verdict).toBe("allowed");
  expect(observe(writer.read().bytes, now)).toMatchObject({
    result: "observed",
    decision: { value: true, reason: "STATIC" },
  });
});
