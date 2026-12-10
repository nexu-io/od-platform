import { expect, it } from "vitest";
import { context, fixture, key, registered, time } from "../fixtures/feature-evaluation.ts";
import { createTestFlagProvider } from "../../registry/feature-evaluation.ts";

it.each(["runtime", "workbench"] as const)("evaluates the isolated %s plane", (plane) => {
  const { provider } = registered(fixture(plane));
  expect(provider.resolveBooleanEvaluation(key, false, { ...context, plane })).toEqual({
    value: true,
    reason: "STATIC",
  });
  expect(
    provider.resolveBooleanEvaluation(key, true, {
      ...context,
      plane: plane === "runtime" ? "workbench" : "runtime",
    }).value,
  ).toBe(false);
});

it.each([
  { environment: "prod" },
  { environment: "staging" },
  { environment: "unknown" },
  { productId: "another" },
  { productEnabled: false },
  { coarseFlags: {} },
  { coarseFlags: { save: false } },
  { capabilities: ["cloudSave@2"] },
])("denies when a trusted environment or product upper bound fails %j", (patch) => {
  expect(
    registered().provider.resolveBooleanEvaluation(key, true, { ...context, ...patch }).value,
  ).toBe(false);
});

it.each(["example", "example.save", "example.persist", key])(
  "denies missing or closed policy %s",
  (id) => {
    const snapshot = fixture();
    delete snapshot.flags[id];
    expect(registered(snapshot).provider.resolveBooleanEvaluation(key, true, context).value).toBe(
      false,
    );
    snapshot.flags[id] = false;
    expect(registered(snapshot).provider.resolveBooleanEvaluation(key, true, context).value).toBe(
      false,
    );
  },
);

it("keeps unknown flags and group nodes off even with an optimistic default", () => {
  const { provider } = registered();
  expect(provider.resolveBooleanEvaluation("unknown", true, context)).toEqual({
    value: false,
    reason: "FLAG_NOT_FOUND",
  });
  expect(provider.resolveBooleanEvaluation("example", true, context).value).toBe(false);
  expect(provider.resolveBooleanEvaluation(key, true).value).toBe(false);
});

it("rejects tampering, wrong generation, wrong plane, and unavailable registration", () => {
  const { bytes, registration } = registered();
  const rejected = [
    createTestFlagProvider(bytes + " ", registration, () => time),
    createTestFlagProvider(bytes, { ...registration, generation: 2 }, () => time),
    createTestFlagProvider(bytes, { ...registration, plane: "workbench" }, () => time),
    createTestFlagProvider("", registration, () => time),
    registered({ ...fixture(), plane: "group" as never, flags: { example: true } }).provider,
    registered({ ...fixture(), plane: "unknown" as never }).provider,
  ];
  for (const provider of rejected)
    expect(provider.resolveBooleanEvaluation(key, true, context)).toEqual({
      value: false,
      reason: "ERROR",
    });
});

it("rejects invalid registered metadata and policy", () => {
  const duplicate = fixture();
  duplicate.tree.nodes.push(duplicate.tree.nodes[0]!);
  const orphan = fixture();
  orphan.tree.nodes[3]!.parentId = "missing";
  const unknown = fixture();
  unknown.flags.missing = true;
  const extended = { ...fixture(), scope: "unrecognized" };
  for (const snapshot of [
    duplicate,
    orphan,
    unknown,
    extended,
    { ...fixture(), environment: "prod" },
  ])
    expect(registered(snapshot).provider.resolveBooleanEvaluation(key, true, context).value).toBe(
      false,
    );
});

it("expires an already loaded snapshot without extending its lease on evaluation", () => {
  let now = time;
  const { provider } = registered(fixture(), () => now);
  expect(provider.resolveBooleanEvaluation(key, false, context).value).toBe(true);
  now = -Infinity;
  expect(provider.resolveBooleanEvaluation(key, true, context).value).toBe(false);
  now = time + 60_000;
  expect(provider.resolveBooleanEvaluation(key, true, context)).toEqual({
    value: false,
    reason: "ERROR",
  });
});

function decide(
  snapshot = fixture(),
  ctx: Parameters<
    ReturnType<typeof createTestFlagProvider>["resolveBooleanEvaluation"]
  >[2] = context,
) {
  return registered(snapshot).provider.resolveBooleanEvaluation(key, true, ctx);
}

const disabled = { value: false, reason: "DISABLED" };
const invalid = { value: false, reason: "ERROR" };

it.each([
  { accountId: "qa-2" },
  { organizations: ["org-2"] },
  { work: { id: "work-2", version: "v1" } },
  { work: { id: "work-1", version: "v2" } },
])("denies verified subjects outside the approved intersection %j", (patch) => {
  expect(decide(fixture(), { ...context, identity: { ...context.identity, ...patch } })).toEqual(
    disabled,
  );
});

it("requires a verified account and runtime work regardless of percentage", () => {
  const { identity: _, ...anonymous } = context;
  const { work: _work, ...account } = context.identity;
  expect(decide(fixture(), anonymous)).toEqual(disabled);
  expect(decide(fixture(), { ...context, identity: account })).toEqual(disabled);
  expect(
    decide(fixture("workbench"), { ...context, plane: "workbench", identity: account }).value,
  ).toBe(true);
});

it.each([
  { deniedAccounts: ["qa-1"] },
  { deniedOrganizations: ["org-2"] },
  { deniedWorks: [{ id: "work-1", version: "v1" }] },
])("explicit deny overrides scoped allow and propagates from parent %j", (deny) => {
  const snapshot = fixture();
  Object.assign(snapshot.scopes["example.persist"]!, deny);
  expect(
    decide(snapshot, {
      ...context,
      identity: { ...context.identity, organizations: ["org-1", "org-2"] },
    }),
  ).toEqual(disabled);
});

it.each([key, "example.persist"])("defaults off for missing scope or empty audience %s", (id) => {
  const snapshot = fixture();
  delete snapshot.scopes[id];
  expect(decide(snapshot)).toEqual(disabled);
  const noWorks = fixture();
  noWorks.scopes[id]!.works = [];
  expect(decide(noWorks)).toEqual(disabled);
  const zero = fixture();
  zero.scopes[id]!.percentage = 0;
  expect(decide(zero)).toEqual(disabled);
});

it("rejects a runtime scope without works or scope without flag", () => {
  const snapshot = fixture();
  delete snapshot.scopes[key]!.works;
  expect(decide(snapshot)).toEqual(invalid);
  const noFlag = fixture();
  delete noFlag.flags[key];
  expect(decide(noFlag)).toEqual(invalid);
  expect(decide({ ...fixture(), scopes: undefined as never })).toEqual(invalid);
});

it.each(["works", "deniedWorks"])("rejects %s in workbench rules", (field) => {
  const snapshot = fixture("workbench");
  Object.assign(snapshot.scopes[key]!, { [field]: [] });
  expect(decide(snapshot, { ...context, plane: "workbench" })).toEqual(invalid);
});

it("keeps the cohort stable and monotonic within its approved audience", () => {
  const accounts = Array.from({ length: 100 }, (_, i) => `qa-${i}`);
  const selected = (percentage: number) => {
    const snapshot = fixture();
    for (const rule of Object.values(snapshot.scopes)) rule.accounts = accounts;
    snapshot.scopes[key]!.percentage = percentage;
    const { provider } = registered(snapshot);
    return accounts.filter(
      (accountId) =>
        provider.resolveBooleanEvaluation(key, false, {
          ...context,
          identity: { ...context.identity, accountId },
        }).value,
    );
  };
  const first = selected(30);
  const expanded = selected(60);
  expect(first.length).toBeGreaterThan(0);
  expect(first).toEqual(selected(30));
  expect(first.every((id) => expanded.includes(id))).toBe(true);
  expect(selected(0)).toEqual([]);
  expect(selected(100)).toEqual(accounts);
});

it.each([
  { percentage: -1 },
  { percentage: 101 },
  { percentage: 5.5 },
  { rolloutId: "" },
  { accounts: [""] },
  { deniedAccounts: [" qa-1"] },
  { deniedOrganizations: ["org-1\n"] },
  { deniedWorks: [{ id: "work-1", version: " v1" }] },
  { works: [{ id: "work-1", version: "v1", extra: true }] },
  { organization: ["org-1"] },
])("denies malformed registered rule %j", (patch) => {
  const snapshot = fixture();
  Object.assign(snapshot.scopes[key]!, patch);
  expect(decide(snapshot)).toEqual(invalid);
});

it.each(["*", "example", "example.save", "example.persist", key])(
  "kill denies affected descendants: %s",
  (nodeId) => {
    const snapshot = fixture();
    snapshot.kills.push(nodeId);
    expect(decide(snapshot)).toEqual(disabled);
    expect(
      registered(snapshot).provider.resolveBooleanEvaluation("example.persist", false, context)
        .value,
    ).toBe(nodeId === key);
  },
);

it.each([null, {}, "*", ["missing"], [key, key], ["*", "*"], [true]])(
  "rejects malformed registered kill policy %j",
  (kills) => {
    expect(decide({ ...fixture(), kills: kills as never })).toEqual(invalid);
  },
);

it("retains earlier registered snapshots without a kill field", () => {
  expect(decide({ ...fixture(), kills: undefined as never }).value).toBe(true);
});

it("can kill a known default-off node without invalidating other nodes", () => {
  const snapshot = fixture();
  delete snapshot.flags[key];
  delete snapshot.scopes[key];
  snapshot.kills.push(key);
  expect(decide(snapshot)).toEqual(disabled);
  expect(
    registered(snapshot).provider.resolveBooleanEvaluation("example.persist", true, context).value,
  ).toBe(true);
});

it("rejects a kill for the other control plane", () => {
  const snapshot = fixture();
  snapshot.tree.nodes[3]!.controlPlane = "workbench";
  delete snapshot.flags[key];
  delete snapshot.scopes[key];
  snapshot.kills.push(key);
  expect(decide(snapshot)).toEqual(invalid);
});

it("applies the registered workbench kill independently", () => {
  const snapshot = fixture("workbench");
  snapshot.kills.push("*");
  expect(decide(snapshot, { ...context, plane: "workbench" })).toEqual(disabled);
  expect(decide(fixture()).value).toBe(true);
});
