import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { featureTreeFixture } from "../fixtures/feature-tree.ts";
import { createTestFlagProvider } from "./feature-evaluation.ts";

const time = Date.parse("2027-01-01T00:00:00Z");
const key = "example.get";
const context = {
  environment: "test",
  plane: "runtime" as const,
  productId: "example",
  productEnabled: true,
  coarseFlags: { save: true },
  capabilities: ["cloudSave@1"],
};

function fixture(plane: "runtime" | "workbench" = "runtime") {
  const tree = featureTreeFixture("2027-01-31");
  tree.nodes[0]!.coarseFlagRef = "save";
  for (const node of tree.nodes) {
    if (node.controlPlane !== "group") node.controlPlane = plane;
  }
  return {
    environment: "test",
    plane,
    generation: 1,
    expiresAt: time + 60_000,
    tree,
    flags: Object.fromEntries(tree.nodes.map((node) => [node.nodeId, true])),
  };
}

function registered(snapshot = fixture(), clock = () => time) {
  const bytes = JSON.stringify(snapshot);
  const registration = {
    digest: createHash("sha256").update(bytes).digest("hex"),
    generation: snapshot.generation,
    plane: snapshot.plane,
  };
  return { bytes, registration, provider: createTestFlagProvider(bytes, registration, clock) };
}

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
