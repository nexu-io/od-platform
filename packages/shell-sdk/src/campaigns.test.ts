import { createFakeHost } from "@opendesignai/contracts/testing";
import {
  createHostBridge,
  hostOk,
  SPEC_VERSION,
  type CapabilityHandler,
} from "@opendesignai/contracts";
import { expect, it, vi } from "vitest";
import { connectShell, createShellSdk, withInvokeOptions } from "./index.ts";

it("offers the typed client only for a host that advertises campaigns@1", async () => {
  const list = vi.fn<CapabilityHandler>(({ placement }) =>
    hostOk({
      serverTime: "2026-12-05T10:00:00Z",
      placements: placement
        ? [
            {
              placement,
              campaignId: "winter",
              startsAt: "2026-12-05T08:00:00Z",
              endsAt: "2026-12-06T08:00:00Z",
              copy: { "hero.title": "Winter" },
            },
          ]
        : [],
    }),
  );
  const host = createHostBridge({
    info: { product: "alpha", hostKind: "test", shellVersion: "1", specVersion: SPEC_VERSION },
    providers: [{ id: "campaigns@1", methods: { list }, events: ["changed"] }],
  });
  const sdk = await connectShell(host.bridge);
  expect(sdk.available("campaigns@1")).toBe(true);
  const client = sdk.campaigns!;
  await expect(client.list()).resolves.toEqual(
    hostOk({ serverTime: "2026-12-05T10:00:00Z", placements: [] }),
  );
  await expect(client.list({ placement: "alpha:hero" })).resolves.toMatchObject({
    ok: true,
    data: { placements: [{ campaignId: "winter", placement: "alpha:hero" }] },
  });
  const changed = vi.fn<(payload: null) => void>();
  const off = client.on("changed", changed);
  host.emit("campaigns@1", "changed", null);
  off();
  host.emit("campaigns@1", "changed", null);
  expect(changed).toHaveBeenCalledExactlyOnceWith(null);
  await expect(
    withInvokeOptions(sdk, { signal: AbortSignal.abort() }).campaigns?.list(),
  ).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
  expect(createShellSdk(host.bridge, []).campaigns).toBeUndefined();
  expect(
    createShellSdk(host.bridge, [{ name: "campaigns", version: "1", status: "unavailable" }])
      .campaigns,
  ).toBeUndefined();
});

it("lists seeded placements and receives changes through the fake host", async () => {
  const placement = {
    campaignId: "winter",
    placement: "alpha:hero",
    startsAt: "2026-12-05T08:00:00Z",
    endsAt: "2026-12-06T08:00:00Z",
    copy: { title: "Winter" },
  };
  const host = createFakeHost({
    product: "alpha",
    state: {
      campaigns: { serverTime: placement.startsAt, placements: [placement] },
    },
  });
  const sdk = await connectShell(host.bridge);
  const client = sdk.campaigns!;
  await expect(client.list({ placement: "alpha:hero" })).resolves.toEqual(
    hostOk(host.state.campaigns),
  );
  await expect(client.list({ placement: "alpha:missing" })).resolves.toEqual(
    hostOk({ serverTime: placement.startsAt, placements: [] }),
  );
  const changed = vi.fn<(payload: null) => void>();
  const off = client.on("changed", changed);
  host.emit("campaigns@1", "changed", null);
  off();
  expect(changed).toHaveBeenCalledExactlyOnceWith(null);
});
