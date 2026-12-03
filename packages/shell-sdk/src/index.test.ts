import { hostOk, type TrackEvent, type UniversalHostBridge } from "@open-design/contracts";
import { createFakeHost } from "@open-design/contracts/testing";
import { describe, expect, expectTypeOf, it } from "vitest";
import { connectShell, createShellSdk } from "./index.ts";

describe("createShellSdk", () => {
  it("calls capabilities through the bridge with typed results", async () => {
    const host = createFakeHost({ product: "motion" });
    const sdk = await connectShell(host.bridge);

    const account = await sdk.session.getAccount();
    expect(account).toMatchObject({ ok: true, data: { state: "signed-in" } });
    if (account.ok)
      expectTypeOf(account.data.state).toEqualTypeOf<
        "signed-in" | "signed-out" | "reauth-required" | "unavailable"
      >();

    await sdk.storage.set({ key: "drafts.v1", value: "[]" });
    expect([...host.state.storage.local.keys()]).toEqual(["od.motion.v1.drafts.v1"]);
    await expect(sdk.chrome.openSettings({ section: "models" })).resolves.toEqual(hostOk(null));
    expect(
      host.calls.filter((call) => call.kind === "invoke").map((call) => call.capability),
    ).toEqual(["session@1", "storage@1", "chrome@1"]);
  });

  it("subscribes to events and unsubscribes", async () => {
    const host = createFakeHost({ product: "motion" });
    const sdk = await connectShell(host.bridge);
    const locales: string[] = [];
    const off = sdk.i18n.on("localeChanged", ({ locale }) => locales.push(locale));
    const topics: unknown[] = [];
    const offTopic = sdk.events.on("motion:saved", (payload) => topics.push(payload));
    await sdk.i18n.setLocale({ locale: "zh-CN" });
    await sdk.events.publish({ topic: "motion:saved", payload: { id: "p1" } });
    off();
    offTopic();
    expect(locales).toEqual(["zh-CN"]);
    expect(topics).toEqual([{ id: "p1" }]);
    expect(host.activeSubscriptions()).toBe(0);
  });

  it("leaves the optional models group undefined when the shell lacks it", async () => {
    const host = createFakeHost({ product: "motion", capabilities: ["session@1"] });
    const sdk = await connectShell(host.bridge);
    expect(sdk.models).toBeUndefined();
    expect(sdk.available("session@1")).toBe(true);
    expect(sdk.available("billing@1")).toBe(false);
    await expect(sdk.billing.getSummary()).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });

    const full = await connectShell(createFakeHost({ product: "motion" }).bridge);
    await expect(full.models?.listModels({ kind: "image" })).resolves.toMatchObject({ ok: true });
  });

  it("treats capabilities offered as unavailable as missing", () => {
    const sdk = createShellSdk(createFakeHost({ product: "motion" }).bridge, [
      { name: "models", version: "1.0.0", status: "unavailable" },
      { name: "session", version: "1.2.0", status: "degraded" },
    ]);
    expect(sdk.models).toBeUndefined();
    expect(sdk.available("session@1")).toBe(true);
  });

  it("never throws, even when the bridge breaks the contract", async () => {
    const broken: UniversalHostBridge = {
      info: () => Promise.reject(new Error("down")),
      capabilities: () => Promise.reject(new Error("down")),
      invoke: () => {
        throw new Error("sync throw");
      },
      subscribe: () => {
        throw new Error("sync throw");
      },
    };
    const sdk = await connectShell(broken);
    await expect(sdk.tracking.track({ event: "x" })).resolves.toMatchObject({
      ok: false,
      error: { code: "INTERNAL_ERROR", message: "sync throw" },
    });
    expect(() => sdk.session.on("accountChanged", () => {})()).not.toThrow();

    const malformed = createShellSdk(
      { ...broken, invoke: async () => "nope" as never, subscribe: () => () => {} },
      [],
    );
    await expect(malformed.session.getAccount()).resolves.toMatchObject({
      ok: false,
      error: { code: "INTERNAL_ERROR" },
    });
  });

  it("types params and events per capability", async () => {
    const sdk = await connectShell(createFakeHost({ product: "motion" }).bridge);
    expectTypeOf(sdk.storage.get).parameter(0).toEqualTypeOf<{
      key: string;
      area?: "local" | "session";
    }>();
    expectTypeOf(sdk.billing.getSummary)
      .parameter(0)
      .toEqualTypeOf<{ refresh?: boolean } | undefined>();
    expectTypeOf(sdk.chrome.on).parameter(0).toEqualTypeOf<"leaveRequested">();
    expectTypeOf(sdk.session).not.toHaveProperty("deleteAccount");
    // The shell adds the product id to analytics events; products cannot send one.
    expectTypeOf<TrackEvent>().not.toHaveProperty("product");
    expectTypeOf(sdk.tracking.track).parameter(0).toEqualTypeOf<TrackEvent>();
    expect("deleteAccount" in sdk.session).toBe(false);
  });
});
