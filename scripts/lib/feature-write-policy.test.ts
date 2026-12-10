import { expect, it, vi } from "vitest";
import { context, fixture, key, registered, time } from "../fixtures/feature-evaluation.ts";
import { readChangeRequest, type ChangeRequest } from "./feature-change.ts";
import { createTestFlagProvider } from "../../registry/feature-evaluation.ts";
import { authorizeTestChange, type FeatureWritePolicy } from "./feature-write-policy.ts";

function attempt(
  patch: Partial<ChangeRequest> = {},
  initial = fixture(),
  actor = "qa-1",
  approver = "owner-1",
  approved = true,
) {
  const request = {
    nodeId: key,
    field: "flag",
    value: true,
    expectedGeneration: 1,
    policyRevision: "p1",
    approvalRef: "ref",
    actionId: "a1",
    changeId: "c1",
    rolloutId: "rollout-1",
    reason: "fixture",
    deliveries: [{ nodeId: key, deliveryId: "d1" }],
    ...patch,
  };
  const source = registered(initial);
  const approval = {
    actor,
    approver,
    beforeDigest: source.registration.digest,
    requestDigest: readChangeRequest(request).digest,
  };
  const policy: FeatureWritePolicy = {
    revision: "p1",
    can: (name, target, role) =>
      target.plane === "runtime" &&
      target.product === (target.level === 0 ? "*" : "example") &&
      name === (role === "edit" ? "qa-" : "owner-") + target.level,
    guard: (name, target) =>
      name === "guard" && target.plane === "runtime" && [0, 1, 4].includes(target.level)
        ? "guard-policy"
        : undefined,
    approval: (ref) => (approved && ref === "ref" ? approval : undefined),
  };
  const run = (change: unknown = request, from = source, at = time) =>
    authorizeTestChange(from.bytes, from.registration, policy, actor, change, at);
  return { request, source, approval, policy, run };
}

function enabled(source: ReturnType<typeof authorizeTestChange>) {
  return createTestFlagProvider(
    source.bytes,
    source.registration,
    () => time,
  ).resolveBooleanEvaluation(key, true, context).value;
}

it.each([
  ["kill", "*", true, 0],
  ["flag", key, false, 1],
  ["accounts", key, [], 2],
  ["works", key, [], 3],
  ["percentage", key, 0, 4],
] as const)("authorizes level for %s", (field, nodeId, value, level) => {
  const patch = { field, nodeId, value };
  expect(enabled(attempt(patch, fixture(), "qa-" + level, "owner-" + level).run())).toBe(false);
  expect(attempt(patch, fixture(), "qa-" + (level + 1), "owner-" + level).run).toThrow(
    "missing approval",
  );
});

it("requires exact independent approval and previous generation", () => {
  expect(attempt({}, fixture(), "qa-1", "qa-1").run).toThrow("missing approval");
  expect(attempt({}, fixture(), "qa-1", "owner-2").run).toThrow("missing approval");
  expect(attempt({}, fixture(), "qa-1", "owner-1", false).run).toThrow("missing approval");
  const change = attempt();
  expect(() => change.run({ ...change.request, value: false })).toThrow("missing approval");
  change.approval.beforeDigest = "other";
  expect(change.run).toThrow("missing approval");
  const guardApprover = attempt({}, fixture(), "qa-1", "guard");
  guardApprover.policy.can = () => true;
  expect(guardApprover.run).toThrow("missing approval");
  expect(attempt({ expectedGeneration: 2 }).run).toThrow("generation conflict");
  expect(attempt({ policyRevision: "p0" }).run).toThrow("invalid request");
});

it("refuses unregistered, expired, wrong-plane or unauthorized source boundaries", () => {
  const a = attempt();
  expect(() => a.run(a.request, { ...a.source, bytes: a.source.bytes + " " })).toThrow(
    "Unregistered snapshot",
  );
  expect(() => a.run(a.request, a.source, time + 60_000)).toThrow("Invalid snapshot");
  expect(attempt({}, { ...fixture(), environment: "prod" }).run).toThrow("Invalid snapshot");
  expect(attempt({}, fixture("workbench")).run).toThrow("missing approval");
  const workbench = attempt({ field: "works", value: [] }, fixture("workbench"), "qa-3", "owner-3");
  const guard = vi.fn<FeatureWritePolicy["guard"]>(workbench.policy.guard);
  workbench.policy.guard = guard;
  expect(workbench.run).toThrow("unknown scope");
  const noScope = attempt({ nodeId: "example", field: "accounts", value: [] });
  noScope.policy.guard = guard;
  expect(noScope.run).toThrow("missing scope");
  expect(guard).not.toHaveBeenCalled();
});

it("rejects unrelated delivery, wrong rollout, and malformed policy approval", () => {
  expect(attempt({ deliveries: [{ nodeId: "example.persist", deliveryId: "d1" }] }).run).toThrow(
    "invalid request",
  );
  expect(attempt({ rolloutId: "other" }).run).toThrow("wrong rollout");
  const change = attempt();
  change.policy.can = () => 1 as never;
  expect(change.run).toThrow("missing approval");
});

it.each(["retiring", "overdue", "cleanup"])(
  "blocks new grants and elevations with %s metadata",
  (status) => {
    const initial = fixture();
    const node = initial.tree.nodes[3]!;
    if (status === "retiring") node.status = "retiring";
    else if (status === "overdue") node.reviewAt = "2026-12-31";
    else node.cleanupAt = "2026-12-31";
    expect(registered(initial).provider.resolveBooleanEvaluation(key, true, context).value).toBe(
      true,
    );
    expect(
      attempt({ field: "accounts", value: ["qa-1", "qa-2"] }, initial, "qa-2", "owner-2").run,
    ).toThrow("lifecycle prohibits expansion");
    initial.flags[key] = false;
    initial.flags.example = false;
    expect(attempt({}, initial).run).toThrow("lifecycle prohibits expansion");
    expect(attempt({ nodeId: "example" }, initial).run).toThrow("lifecycle prohibits expansion");
    initial.kills.push("*");
    expect(
      attempt({ nodeId: "*", field: "kill", value: false }, initial, "qa-0", "owner-0").run,
    ).toThrow("lifecycle prohibits expansion");
    const kill = attempt(
      { field: "kill", value: true, approvalRef: "guard-policy" },
      initial,
      "guard",
    );
    expect(kill.run().registration.generation).toBe(2);
  },
);

it("checks ancestors and permits a reviewed node through its UTC review day", () => {
  const initial = fixture();
  initial.flags[key] = false;
  initial.tree.nodes[2]!.reviewAt = "2026-12-31";
  expect(attempt({}, initial).run).toThrow("lifecycle prohibits expansion");
  initial.tree.nodes[2]!.reviewAt = "2027-01-01";
  expect(enabled(attempt({}, initial).run())).toBe(true);
});

it("requires true guard reduction and fresh approval to unkill", () => {
  const initial = fixture();
  initial.scopes[key]!.percentage = 50;
  const guard = (patch: Partial<ChangeRequest>) =>
    attempt({ approvalRef: "guard-policy", ...patch }, initial, "guard");
  expect(enabled(guard({ field: "percentage", value: 0 }).run())).toBe(false);
  for (const patch of [
    { field: "percentage", value: 50 },
    { field: "percentage", value: 100 },
    { field: "flag", value: false },
    { field: "kill", value: false },
  ])
    expect(guard(patch).run).toThrow("guard may only reduce");
  initial.kills.push(key);
  expect(guard({ field: "kill", value: true }).run).toThrow("guard may only reduce");
  initial.scopes[key]!.percentage = 100;
  const unkill = attempt({ field: "kill", value: false }, initial);
  expect(enabled(unkill.run())).toBe(true);
  expect(attempt({ field: "kill", value: false }, initial, "qa-1", "owner-1", false).run).toThrow(
    "missing approval",
  );
});
