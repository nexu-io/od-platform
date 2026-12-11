import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.useRealTimers());
import featureTree from "../../../registry/feature-tree.json" with { type: "json" };
import { STAGING_MOTION_SERVICE } from "../../../registry/staging-release.ts";
import { OFREP_BULK_PATH, FEATURE_EVENTS_PATH } from "../../../registry/feature-protocol.ts";
import type { ReleaseAudience } from "./pointers/model.ts";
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
  expect(response.headers.get("Deprecation")).toMatch(/^@\d+$/);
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
    expect((await app.request(batchRequest())).status).toBe(404);
    expect((await app.request(FEATURE_EVENTS_PATH)).status).toBe(404);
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

function batchRequest(product = MOTION_PRODUCT, etag?: string) {
  return new Request(`https://apps-test.powerformer.net${OFREP_BULK_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(etag && { "If-None-Match": etag }) },
    body: JSON.stringify({
      context: { product, targetingKey: actor.accountId, statisticsConsent: true },
    }),
  });
}

const allowed = { flags: [{ key: probe, value: true, reason: "STATIC" }] };
const denied = { flags: [{ key: probe, value: false, reason: "DISABLED" }] };
function batchGateway(read: TestFeatureInputs["read"]) {
  let subject: ReleaseAudience | undefined;
  const consent = vi.fn<() => Promise<ReleaseAudience | undefined>>(async () => subject);
  const timing = vi.fn<(phase: string, duration: number) => void>();
  const app = createGateway({
    registry,
    deployment: "test",
    testFeature: createTestFeatureDecision(registry, { read, identity: async () => actor }),
    statisticsConsent: {
      audience: consent,
      choice: async () => new Response(null, { status: 404 }),
    },
    featureTiming: timing,
  });
  return {
    app,
    consent,
    timing,
    grant(
      value: ReleaseAudience | undefined = {
        statisticsConsent: true,
        subject: { kind: "account", id: actor.accountId },
      },
    ) {
      subject = value;
    },
    revoke() {
      subject = undefined;
    },
  };
}

it("evaluates the public namespace using trusted consent with conditional responses and no flag-store round trips", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const read = vi.fn<TestFeatureInputs["read"]>(async () => registered());
  const { app, consent, timing, grant, revoke } = batchGateway(read);
  const batch = (product?: string, etag?: string) => app.request(batchRequest(product, etag));
  expect(await (await batch("game")).json()).toEqual({ flags: [] });
  expect(consent).not.toHaveBeenCalled();
  const stable = await batch();
  expect(stable.headers.get("cache-control")).toBe("private, no-store");
  expect(await stable.json()).toEqual(denied);
  grant({ statisticsConsent: true, subject: { kind: "visitor", id: actor.accountId } });
  expect(await (await batch()).json()).toEqual(denied);
  grant();
  const admitted = await batch();
  expect(await admitted.json()).toEqual(allowed);
  const etag = admitted.headers.get("etag")!;
  for (const response of await Promise.all(
    Array.from({ length: 100 }, () => batch(undefined, etag)),
  )) {
    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
  }
  expect((await batch(undefined, `"other", W/${etag}`)).status).toBe(304);
  expect(read).toHaveBeenCalledOnce();
  expect(timing).toHaveBeenCalledWith("admission", expect.any(Number));
  expect(timing).toHaveBeenCalledWith("evaluation", expect.any(Number));
  revoke();
  const revoked = await batch(undefined, etag);
  expect(revoked.status).toBe(200);
  expect(await revoked.json()).toEqual(denied);
});

it("never awaits flag storage even at startup or hard expiry", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const source = registered();
  const cold = Promise.withResolvers<typeof source>();
  const hung = Promise.withResolvers<typeof source>();
  const read = vi
    .fn<TestFeatureInputs["read"]>()
    .mockReturnValueOnce(cold.promise)
    .mockReturnValue(hung.promise);
  const { app, grant } = batchGateway(read);
  grant();
  const batch = () => app.request(batchRequest());
  const failure = { flags: [{ key: probe, errorCode: "GENERAL" }] };
  expect(await (await batch()).json()).toEqual(failure);
  cold.resolve(source);
  await vi.advanceTimersByTimeAsync(0);
  expect(await (await batch()).json()).toEqual(allowed);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(await (await batch()).json()).toEqual(allowed);
  await vi.advanceTimersByTimeAsync(1);
  expect(await (await batch()).json()).toEqual(failure);
  expect(read).toHaveBeenCalledTimes(2);
});

it("notifies an SSE reader of a changed lease without serializing flag policy or identity", async () => {
  const initial = snapshot();
  let source = registered(initial);
  const { app, grant } = batchGateway(async () => source);
  grant();
  expect(await (await app.request(batchRequest())).json()).toEqual(allowed);
  const response = await app.request(FEATURE_EVENTS_PATH);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const stream = response.body!.getReader();
  const next = async () => new TextDecoder().decode((await stream.read()).value);
  try {
    expect(await next()).toBe("event: connected\ndata: {}\n\n");
    initial.generation++;
    initial.kills.push(probe);
    source = registered(initial);
    const before = performance.now();
    const changed = await next();
    expect(changed).toBe("event: refresh\ndata: {}\n\n");
    expect(performance.now() - before).toBeLessThan(4_000);
    expect(await (await app.request(batchRequest())).json()).toEqual(denied);
  } finally {
    await stream.cancel();
  }
}, 10_000);

it("rejects cross-origin and malformed/oversized requests without calling consent", async () => {
  const { app, consent } = batchGateway(async () => registered());
  const request = (body: string, extra: Record<string, string> = {}) =>
    app.request(OFREP_BULK_PATH, {
      method: "POST",
      headers: { "Content-Type": "Application/JSON", ...extra },
      body,
    });
  expect(
    (await request('{"context":{"product":"motion"}}', { Origin: "https://outside.invalid" }))
      .status,
  ).toBe(403);
  expect(
    (await app.request(FEATURE_EVENTS_PATH, { headers: { "Sec-Fetch-Site": "cross-site" } }))
      .status,
  ).toBe(403);
  for (const body of ["not JSON", "{}", '{"context":{"product":3}}', " ".repeat(4097)]) {
    expect((await request(body)).status).toBe(400);
  }
  expect(consent).not.toHaveBeenCalled();
  expect((await request('{"context":{"product":"game"}}')).status).toBe(200);
});

it("limits SSE connections and frees capacity when clients disconnect", async () => {
  const app = gateway();
  const streams = await Promise.all(
    Array.from({ length: 128 }, () => app.request(FEATURE_EVENTS_PATH)),
  );
  expect(streams.every(({ status }) => status === 200)).toBe(true);
  expect((await app.request(FEATURE_EVENTS_PATH)).status).toBe(429);
  await Promise.all(streams.map((stream) => stream.body!.cancel()));
  const reopened = await app.request(FEATURE_EVENTS_PATH);
  expect(reopened.status).toBe(200);
  await reopened.body!.cancel();
});

it("ends an SSE stream on gateway drain", async () => {
  let draining = false;
  const app = createGateway({ registry, deployment: "test", isDraining: () => draining });
  const response = await app.request(FEATURE_EVENTS_PATH);
  const stream = response.body!.getReader();
  expect((await stream.read()).done).toBe(false);
  draining = true;
  expect((await stream.read()).done).toBe(true);
});
