import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.useRealTimers());
import featureTree from "../../../registry/feature-tree.json" with { type: "json" };
import { STAGING_MOTION_SERVICE } from "../../../registry/staging-release.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { createGateway } from "./app.ts";
import { createTestFeatureDecision, type TestFeatureInputs } from "./feature-decision.ts";
import {
  FEATURE_PROBE_PATH,
  FEATURE_PROBE,
  FEATURE_PROBE_PRODUCT,
} from "../../../registry/feature-probe.ts";

const registry = { products: [{ name: MOTION_PRODUCT, serviceUrl: "http://fixture.invalid" }] };
const probe = FEATURE_PROBE;
const actor = { accountId: "qa-allowed", organizations: [] };
const releaseId = `sha256:${"a".repeat(64)}`;

function snapshot() {
  return {
    environment: "test",
    plane: "workbench" as const,
    generation: 1,
    expiresAt: Date.now() + 60_000,
    tree: structuredClone(featureTree),
    flags: Object.fromEntries(
      featureTree.nodes
        .filter(({ productId }) => productId === FEATURE_PROBE_PRODUCT)
        .map(({ nodeId }) => [nodeId, true]),
    ),
    scopes: { [probe]: { accounts: [actor.accountId], rolloutId: "probe", percentage: 100 } },
    kills: [] as string[],
  };
}

function registered(value = snapshot()) {
  const bytes = JSON.stringify(value);
  return {
    bytes,
    registration: {
      digest: createHash("sha256").update(bytes).digest("hex"),
      generation: value.generation,
      plane: value.plane,
    },
  };
}

function gateway(testFeature?: TestFeatureInputs, deployment = "test", products = registry) {
  return createGateway({
    registry: products,
    deployment,
    releaseId,
    ...(testFeature && { testFeature: createTestFeatureDecision(products, testFeature) }),
  });
}

it("serves a closed non-cacheable decision before storage/identity wiring", async () => {
  const response = await gateway().request(FEATURE_PROBE_PATH);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("x-od-release")).toBe(releaseId);
  expect(await response.json()).toEqual({ value: false, reason: "DISABLED" });
});

it.each(["prod", "staging", "gr-a", "local", ""])(
  "does not mount the decision route in %s",
  async (deployment) => {
    const app = gateway(
      { read: async () => registered(), identity: async () => actor },
      deployment,
      deployment === "staging"
        ? { products: [{ name: MOTION_PRODUCT, serviceUrl: STAGING_MOTION_SERVICE }] }
        : registry,
    );
    expect((await app.request(FEATURE_PROBE_PATH)).status).toBe(404);
  },
);

it("uses only the trusted identity resolver and the actual Motion registry upper bound", async () => {
  const source = registered();
  const inputs = { read: async () => source, identity: async () => actor };
  const response = await gateway(inputs).request(FEATURE_PROBE_PATH);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({
    value: true,
    reason: "STATIC",
    generation: 1,
    digest: source.registration.digest,
  });
  const outside = gateway({
    ...inputs,
    identity: async () => ({ ...actor, accountId: "qa-outside" }),
  });
  expect(
    await (await outside.request(`${FEATURE_PROBE_PATH}?accountId=qa-allowed`)).json(),
  ).toMatchObject({ value: false, reason: "DISABLED" });
  const anonymous = gateway({ ...inputs, identity: async () => undefined });
  expect(
    await (
      await anonymous.request(FEATURE_PROBE_PATH, { headers: { "x-account-id": actor.accountId } })
    ).json(),
  ).toEqual({ value: false, reason: "DISABLED" });
  expect(
    await (await gateway(inputs, "test", { products: [] }).request(FEATURE_PROBE_PATH)).json(),
  ).toEqual({ value: false, reason: "DISABLED" });
});

it.each(["parent", "kill", "missing", "expired", "tree", "organization"] as const)(
  "fails closed on %s policy",
  async (kind) => {
    const value = snapshot();
    if (kind === "parent") value.flags["motion-test-probe.platform"] = false;
    if (kind === "kill") value.kills.push("motion-test-probe");
    if (kind === "missing") delete value.flags[probe];
    if (kind === "expired") value.expiresAt = Date.now() - 1;
    if (kind === "tree") value.tree.nodes[0]!.name = "Unregistered metadata";
    if (kind === "organization")
      Object.assign(value.scopes[probe], { deniedOrganizations: ["org"] });
    const response = await gateway({
      read: async () => registered(value),
      identity: async () => actor,
    }).request(FEATURE_PROBE_PATH);
    expect(await response.json()).toMatchObject({ value: false });
  },
);

it.each(["digest", "plane"] as const)("rejects an invalid registration %s", async (field) => {
  const source = registered();
  const registration =
    field === "digest"
      ? { ...source.registration, digest: "0".repeat(64) }
      : { ...source.registration, plane: "runtime" as const };
  const app = gateway({
    read: async () => ({ ...source, registration }),
    identity: async () => actor,
  });
  expect(await (await app.request(FEATURE_PROBE_PATH)).json()).toEqual({
    value: false,
    reason: "ERROR",
  });
});

it("never falls back to an earlier allow after a kill or read failure", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const value = snapshot();
  const first = registered(value);
  let source = first;
  let unavailable = false;
  const app = gateway({
    read: async () => {
      if (unavailable) throw new Error("offline");
      return source;
    },
    identity: async () => actor,
  });
  const decision = async () => (await app.request(FEATURE_PROBE_PATH)).json();
  expect(await decision()).toMatchObject({ value: true });
  unavailable = true;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await decision()).toEqual({ value: false, reason: "ERROR" });
  unavailable = false;
  value.generation++;
  value.kills.push(probe);
  source = registered(value);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await decision()).toMatchObject({ value: false, generation: 2 });
  source = first;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await decision()).toEqual({ value: false, reason: "ERROR" });
  value.kills = [];
  source = registered(value);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await decision()).toEqual({ value: false, reason: "ERROR" });
});

it("uses one leased feature snapshot across identities and denies at hard expiry during a hung read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const source = registered();
  const stalled = Promise.withResolvers<typeof source>();
  const read = vi
    .fn<() => Promise<typeof source>>()
    .mockResolvedValueOnce(source)
    .mockReturnValue(stalled.promise);
  const app = gateway({ read, identity: async () => actor });
  const decide = async () => (await app.request(FEATURE_PROBE_PATH)).json();
  expect(await Promise.all([decide(), decide()])).toEqual(
    Array.from({ length: 2 }, () => ({
      value: true,
      reason: "STATIC",
      generation: 1,
      digest: source.registration.digest,
    })),
  );
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(await decide()).toMatchObject({ value: true });
  await vi.advanceTimersByTimeAsync(1);
  expect(await decide()).toEqual({ value: false, reason: "ERROR" });
});
