import { expect, it } from "vitest";
import {
  hostOk,
  toCapabilityId,
  toPublicRegistry,
  type CapabilityId,
  type HostCapabilityStatus,
  type ProductRegistry,
} from "@opendesignai/contracts";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { createShellSdk } from "@opendesignai/shell-sdk";
import { initialPointer, readState, selectedRelease } from "../../gateway/src/pointers/model.ts";
import { context, fixture, key, registered } from "../../../scripts/fixtures/feature-evaluation.ts";

const capability = "cloudSave@1";
const graph = "a".repeat(64);
const pointer = {
  ...initialPointer({ environment: "test", app: "example" }),
  stable: graph,
  candidate: "b".repeat(64),
  weight: 50,
  rolloutId: "rollout-1",
  hostFingerprint: [graph],
  approval: "fixture",
};
const registry: ProductRegistry = {
  products: [{ name: "example", serviceUrl: "https://fixture.invalid", features: { save: true } }],
};

async function workbench(
  snapshot = fixture("workbench"),
  selected = pointer,
  products = registry,
  identity = context.identity,
  hostIds: readonly CapabilityId[] = ["storage@1", capability],
  status: HostCapabilityStatus = "available",
) {
  const release = selectedRelease(readState(selected));
  const host = createFakeHost({
    product: selected.app,
    capabilities: hostIds,
    handlers: {
      [capability]: { get: () => hostOk("fixture") },
      "cloudSave@2": { get: () => hostOk("fixture-v2") },
    },
  });
  const descriptors = (await host.bridge.capabilities()).map((offer) =>
    offer.name === "cloudSave" ? { ...offer, status } : offer,
  );
  const sdk = createShellSdk(host.bridge, descriptors);
  const product = toPublicRegistry(products).products.find((entry) => entry.name === selected.app);
  const supported = sdk.available(capability);
  const capabilities = descriptors.flatMap((offer) => {
    const id = toCapabilityId(offer.name, offer.version);
    return id && sdk.available(id) ? [id] : [];
  });
  const result = registered(snapshot).provider.resolveBooleanEvaluation(key, true, {
    environment: selected.environment,
    plane: "workbench",
    productId: selected.app,
    productEnabled: product !== undefined,
    coarseFlags: product?.features ?? {},
    capabilities,
    identity,
  });
  return {
    release,
    supported,
    allowed: result.value,
    reason: result.reason,
    legacy: sdk.available("storage@1"),
  };
}

it("keeps new workbench behavior default-off independently of the selected App graph", async () => {
  const absent = fixture("workbench");
  delete absent.flags[key];
  delete absent.scopes[key];
  expect(await workbench(absent)).toMatchObject({
    release: graph,
    supported: true,
    allowed: false,
    reason: "DISABLED",
    legacy: true,
  });
  const snapshot = fixture("workbench");
  snapshot.flags[key] = false;
  expect(await workbench(snapshot)).toMatchObject({
    release: graph,
    supported: true,
    allowed: false,
    reason: "DISABLED",
  });
  snapshot.flags[key] = true;
  expect(await workbench(snapshot)).toMatchObject({
    release: graph,
    supported: true,
    allowed: true,
    reason: "STATIC",
  });
  snapshot.kills.push("example.persist");
  expect(await workbench(snapshot)).toMatchObject({
    release: graph,
    supported: true,
    allowed: false,
    reason: "DISABLED",
    legacy: true,
  });
});

it("App pointer rollback changes the graph, independently of host compatibility and feature policy", async () => {
  const rolled = { ...pointer, kill: true };
  expect(await workbench(fixture("workbench"), rolled)).toMatchObject({
    release: "b4",
    supported: true,
    allowed: true,
    reason: "STATIC",
  });
  expect(
    await workbench(fixture("workbench"), rolled, registry, context.identity, ["storage@1"]),
  ).toMatchObject({
    release: "b4",
    supported: false,
    allowed: false,
    reason: "DISABLED",
    legacy: true,
  });
});

it.each(["available", "degraded"] as const)(
  "host %s support is not user authorization",
  async (status) => {
    const shot = fixture("workbench");
    expect(
      await workbench(shot, pointer, registry, context.identity, ["storage@1", capability], status),
    ).toMatchObject({ supported: true, allowed: true, reason: "STATIC" });
    expect(
      await workbench(
        shot,
        pointer,
        registry,
        { ...context.identity, accountId: "outside" },
        ["storage@1", capability],
        status,
      ),
    ).toMatchObject({ supported: true, allowed: false, reason: "DISABLED" });
  },
);

it.each([{ ids: ["storage@1"] }, { ids: ["storage@1", "cloudSave@2"] }] as const)(
  "rejects incompatible actual host capabilities %j",
  async ({ ids }) => {
    expect(
      await workbench(fixture("workbench"), pointer, registry, context.identity, ids),
    ).toMatchObject({
      release: graph,
      supported: false,
      allowed: false,
      reason: "DISABLED",
      legacy: true,
    });
  },
);

it("rejects an unavailable offer", async () => {
  expect(
    await workbench(
      fixture("workbench"),
      pointer,
      registry,
      context.identity,
      ["storage@1", capability],
      "unavailable",
    ),
  ).toMatchObject({ supported: false, allowed: false, reason: "DISABLED" });
});

it.each([
  { products: [] },
  { products: [{ name: "example", features: { save: true } }] },
  {
    products: [
      { name: "example", serviceUrl: "https://fixture.invalid", features: { save: false } },
    ],
  },
])("respects the existing product registry upper bound", async (products) => {
  expect(await workbench(fixture("workbench"), pointer, products)).toMatchObject({
    supported: true,
    allowed: false,
    reason: "DISABLED",
    legacy: true,
  });
});

it("does not authorize workbench behavior with a runtime snapshot or non-Test pointer", async () => {
  expect(await workbench(fixture("runtime"))).toMatchObject({
    supported: true,
    allowed: false,
    reason: "DISABLED",
  });
  expect(await workbench(fixture("workbench"), { ...pointer, environment: "prod" })).toMatchObject({
    supported: true,
    allowed: false,
    reason: "DISABLED",
  });
  const invalid = fixture("workbench");
  invalid.kills.push("missing");
  expect(await workbench(invalid)).toMatchObject({
    supported: true,
    allowed: false,
    reason: "ERROR",
  });
});
