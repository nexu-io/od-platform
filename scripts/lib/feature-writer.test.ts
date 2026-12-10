import { expect, it } from "vitest";
import { context, fixture, key, registered, time } from "../fixtures/feature-evaluation.ts";
import { readChangeRequest, type ChangeRequest } from "./feature-change.ts";
import { createTestFeatureWriter } from "./feature-writer.ts";
import { createTestFlagProvider } from "../../registry/feature-evaluation.ts";
import type { FeatureWritePolicy } from "./feature-write-policy.ts";

function setup(initial = fixture(), clock = () => time) {
  const { bytes, registration } = registered(initial);
  const approvals = new Map<string, NonNullable<ReturnType<FeatureWritePolicy["approval"]>>>();
  const plane = initial.plane;
  const policy: FeatureWritePolicy = {
    revision: "policy-1",
    can: (actor, target, role) =>
      target.plane === plane &&
      target.product === (target.level === 0 ? "*" : "example") &&
      actor === `${plane}-${role}-${target.level}`,
    guard: (actor, target) =>
      actor === `${plane}-guard` && target.plane === plane && [0, 1, 4].includes(target.level)
        ? "guard-policy"
        : undefined,
    approval: (ref) => approvals.get(ref),
  };
  const writer = createTestFeatureWriter({ bytes, registration }, policy, clock);
  const request = (patch: Partial<ChangeRequest> = {}) => {
    const generation = writer.read().registration.generation;
    return {
      nodeId: key,
      field: "flag",
      value: true,
      expectedGeneration: generation,
      policyRevision: policy.revision,
      approvalRef: `ref-${generation}`,
      actionId: `a-${generation}`,
      changeId: `c-${generation}`,
      rolloutId: "rollout-1",
      reason: "test",
      deliveries: [{ nodeId: key, deliveryId: "d-1" }],
      ...patch,
    };
  };
  const approve = (change: ChangeRequest, level = 1) => {
    approvals.set(change.approvalRef, {
      actor: `${plane}-edit-${level}`,
      approver: `${plane}-approve-${level}`,
      beforeDigest: writer.read().registration.digest,
      requestDigest: readChangeRequest(change).digest,
    });
  };
  const observe = () => {
    const { bytes: current, registration: expected } = writer.read();
    return createTestFlagProvider(current, expected, clock).resolveBooleanEvaluation(key, false, {
      ...context,
      plane,
    });
  };
  return { writer, request, approve, observe };
}

it("atomically commits approved enablement with complete immutable audit and separate observation", () => {
  const initial = fixture();
  initial.flags[key] = false;
  const { writer, request, approve, observe } = setup(initial);
  const before = writer.read().registration;
  expect(observe().value).toBe(false);
  const change = request();
  approve(change);
  const receipt = writer.apply("runtime-edit-1", change);
  const after = writer.read().registration;
  const { value: _, nodeId, field, expectedGeneration: _gen, ...metadata } = change;
  expect(receipt).toMatchObject({
    ...metadata,
    verdict: "allowed",
    actor: "runtime-edit-1",
    time: new Date(time).toISOString(),
    scope: { nodeId, field, requestDigest: readChangeRequest(change).digest },
    before,
    after,
  });
  expect(after.generation).toBe(before.generation + 1);
  expect(after.digest).not.toBe(before.digest);
  expect(observe().value).toBe(true);
  receipt.after.generation = 999;
  writer.read().registration.generation = 999;
  expect(writer.audit()[0]!.after).toEqual(after);
  expect(writer.read().registration).toEqual(after);
  const workbench = setup(fixture("workbench"));
  const kill = workbench.request({ field: "kill", value: true, approvalRef: "guard-policy" });
  expect(workbench.writer.apply("runtime-guard", kill).verdict).toBe("denied");
  expect(workbench.writer.apply("workbench-guard", kill).verdict).toBe("allowed");
  expect(workbench.observe().value).toBe(false);
  expect(observe().value).toBe(true);
});

it("denies stale generations, replay and mutation without advancing policy", () => {
  const { writer, request, approve } = setup();
  const accepted = request({ value: false });
  approve(accepted);
  expect(writer.apply("runtime-edit-1", accepted).verdict).toBe("allowed");
  const current = writer.read();
  const stale = request({ expectedGeneration: 1 });
  approve(stale);
  expect(writer.apply("runtime-edit-1", stale).detail).toBe("generation conflict");
  const replay = request({ actionId: accepted.actionId });
  approve(replay);
  expect(writer.apply("runtime-edit-1", replay).detail).toBe("action already applied");
  const bad = writer.apply(Symbol("bad"), request());
  expect(bad).toMatchObject({
    actor: null,
    verdict: "denied",
    before: current.registration,
    after: current.registration,
  });
  expect(writer.read()).toEqual(current);
  for (const receipt of writer.audit()) expect(Object.hasOwn(receipt, "value")).toBe(false);
});

it("guard kills a parent and fresh read denies until an approved unkill", () => {
  const { writer, request, approve, observe } = setup();
  const target = { nodeId: "example", field: "kill" };
  const kill = request({ ...target, value: true, approvalRef: "guard-policy" });
  expect(writer.apply("runtime-guard", kill).verdict).toBe("allowed");
  expect(observe().value).toBe(false);
  const unkill = request({ ...target, value: false });
  expect(writer.apply("runtime-edit-1", unkill).verdict).toBe("denied");
  approve(unkill);
  expect(writer.apply("runtime-edit-1", unkill).verdict).toBe("allowed");
  expect(observe().value).toBe(true);
});

it("retains existing overdue authorization but audits refusal of expansion", () => {
  const initial = fixture();
  initial.tree.nodes[3]!.reviewAt = "2026-12-31";
  const { writer, request, approve, observe } = setup(initial);
  const change = request({ field: "accounts", value: ["qa-1", "qa-2"] });
  approve(change, 2);
  expect(writer.apply("runtime-edit-2", change).detail).toBe("lifecycle prohibits expansion");
  expect(observe().value).toBe(true);
});

it("audits malformed requests and stops expired snapshot writes and reads", () => {
  let now = time;
  const { writer, request, approve, observe } = setup(fixture(), () => now);
  expect(writer.apply("runtime-edit-1", {})).toMatchObject({
    verdict: "denied",
    approvalRef: null,
  });
  const change = request();
  approve(change);
  now += 60_000;
  expect(writer.apply("runtime-edit-1", change)).toMatchObject({
    verdict: "denied",
    detail: "Invalid snapshot",
  });
  expect(observe()).toMatchObject({ value: false, reason: "ERROR" });
  expect(writer.read().registration.generation).toBe(1);
});

it("rejects synchronous reentry without duplicating an audit generation", () => {
  let reenter: (() => void) | undefined;
  const { writer, request, approve } = setup(fixture(), () => {
    reenter?.();
    return time;
  });
  const change = request();
  approve(change);
  reenter = () => void writer.apply("runtime-edit-1", change);
  expect(writer.apply("runtime-edit-1", change).verdict).toBe("allowed");
  expect(writer.audit().map((r) => [r.verdict, r.before.generation, r.after.generation])).toEqual([
    ["denied", 1, 1],
    ["allowed", 1, 2],
  ]);
});
