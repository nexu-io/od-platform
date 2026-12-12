import {
  CAPABILITIES_V1,
  describeCapability,
  hostErr,
  hostOk,
  type CapabilityDefinition,
  type HostCapabilityDescriptor,
  type HostInvokeResult,
  type TrackEvent,
  type UniversalHostBridge,
} from "@opendesignai/contracts";
import { createFakeHost } from "@opendesignai/contracts/testing";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  confirmLeave,
  connectShell,
  createShellSdk,
  withInvokeOptions,
  type ShellSdk,
} from "./index.ts";

describe("confirmLeave", () => {
  const advertisedChrome: HostCapabilityDescriptor = {
    name: "chrome",
    version: "1.0.0",
    status: "available",
    methods: ["confirmLeave"],
  };

  it("takes a request ID and returns a typed confirmation result", async () => {
    expectTypeOf(confirmLeave).toEqualTypeOf<
      (sdk: ShellSdk, requestId: string) => Promise<HostInvokeResult<null>>
    >();

    const { bridge, invokes } = recordingBridge(hostOk(null));
    const sdk = createShellSdk(bridge, [advertisedChrome]);
    await expect(confirmLeave(sdk, "pending")).resolves.toEqual(hostOk(null));
    expect(invokes).toEqual([
      { capability: "chrome@1", method: "confirmLeave", params: { requestId: "pending" } },
    ]);
  });

  it("returns UNSUPPORTED without calling a host that omits the method", async () => {
    const { bridge, invokes } = recordingBridge(hostOk(null));
    const sdk = createShellSdk(bridge, [{ name: "chrome", version: "1.0.0", status: "available" }]);
    await expect(confirmLeave(sdk, "pending")).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });
    expect(invokes).toEqual([]);
  });

  it("rejects a successful reply with non-null data and a diagnostic", async () => {
    const { bridge } = recordingBridge(hostOk("unexpected"));
    const sdk = createShellSdk(bridge, [advertisedChrome]);
    await expect(confirmLeave(sdk, "pending")).resolves.toMatchObject({
      ok: false,
      error: { code: "INTERNAL_ERROR", message: expect.stringMatching(/\S/u) },
    });
  });
});

describe("withInvokeOptions", () => {
  it("applies options to typed and raw calls without affecting the original SDK", async () => {
    const host = createFakeHost({ product: "motion", capabilities: ["session@1", "i18n@1"] });
    const sdk = await connectShell(host.bridge);
    const view = withInvokeOptions(sdk, { signal: AbortSignal.abort() });
    await expect(view.session.getAccount()).resolves.toMatchObject({
      ok: false,
      error: { code: "ABORTED" },
    });
    await expect(view.bridge.invoke("session@1", "getAccount")).resolves.toMatchObject({
      ok: false,
      error: { code: "ABORTED" },
    });
    await expect(sdk.session.getAccount()).resolves.toMatchObject({ ok: true });
    expect(view.available("session@1")).toBe(true);
    expect(view.available("models@1")).toBe(false);
    expect(view.models).toBeUndefined();

    const locales: string[] = [];
    const off = view.i18n.on("localeChanged", ({ locale }) => locales.push(locale));
    await sdk.i18n.setLocale({ locale: "zh-CN" });
    off();
    expect(locales).toEqual(["zh-CN"]);
    expect(host.activeSubscriptions()).toBe(0);
  });

  it("forwards the timeout and lets raw calls override view defaults", async () => {
    const sdk = await connectShell(createFakeHost({ product: "motion" }).bridge);
    const view = withInvokeOptions(sdk, { timeoutMs: 0 });
    await expect(view.models?.listModels()).resolves.toMatchObject({
      ok: false,
      error: { code: "TIMEOUT" },
    });
    await expect(
      view.bridge.invoke("models@1", "listModels", undefined, { timeoutMs: 100 }),
    ).resolves.toMatchObject({ ok: true });
  });
});

describe("createShellSdk", () => {
  it("exposes leave confirmation only when advertised by the host", async () => {
    const host = createFakeHost({ product: "motion" });
    const sdk = await connectShell(host.bridge);
    const view = withInvokeOptions(sdk, { signal: AbortSignal.abort() });
    await expect(view.chrome.confirmLeave?.({ requestId: "old" })).resolves.toMatchObject({
      ok: false,
      error: { code: "ABORTED" },
    });

    const { bridge } = recordingBridge(hostErr("UNSUPPORTED", "method not offered"));
    const oldSdk = await connectShell(bridge);
    expect(oldSdk.available("chrome@1")).toBe(true);
    expect(oldSdk.chrome.confirmLeave).toBeUndefined();
    await expect(
      oldSdk.bridge.invoke("chrome@1", "confirmLeave", { requestId: "old" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
  });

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
      error: { code: "INTERNAL_ERROR", message: expect.stringMatching(/\S/u) },
    });
  });

  it("skips list entries that are not descriptors instead of rejecting", async () => {
    const host = createFakeHost({ product: "motion" });
    const models = { name: "models", version: "1.0.0", status: "available" } as const;
    const listed = [null, undefined, 42, models];
    const sdk = await connectShell({
      ...host.bridge,
      capabilities: async () => listed as never,
    });
    expect(sdk.available("models@1")).toBe(true);
    expect(sdk.available("tracking@1")).toBe(false);
    expect(sdk.models).toBeDefined();
    await expect(sdk.session.getAccount()).resolves.toMatchObject({ ok: true });
    expect(
      host.calls.filter((call) => call.kind === "invoke").map((call) => call.capability),
    ).toEqual(["session@1"]);
    expect(() => createShellSdk(host.bridge, [null] as never)).not.toThrow();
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

/**
 * The v1 surface as published. Removing a method or event from the catalog fails here; adding
 * one means adding it here too.
 */
const V1_SURFACE: Record<string, { methods: string[]; events: string[] }> = {
  "session@1": {
    methods: [
      "getAccount",
      "reportAuthFailure",
      "savePendingIntent",
      "readPendingIntent",
      "clearPendingIntent",
    ],
    events: ["accountChanged"],
  },
  "billing@1": {
    methods: ["getSummary", "getResolutionCap", "openUpgrade", "openCheckout"],
    events: ["summaryChanged"],
  },
  "tracking@1": { methods: ["track", "flush"], events: [] },
  "i18n@1": { methods: ["getLocale", "setLocale", "listLocales"], events: ["localeChanged"] },
  "storage@1": { methods: ["get", "set", "remove"], events: [] },
  "projects@1": { methods: ["getActive", "setActive"], events: ["activeChanged"] },
  "chrome@1": {
    methods: ["navigate", "back", "openSettings", "requestSignIn", "setTitle", "setLeaveGuard"],
    events: ["leaveRequested"],
  },
  "events@1": { methods: ["publish"], events: [] },
  "models@1": { methods: ["listModels"], events: ["catalogChanged"] },
  "campaigns@1": { methods: ["list"], events: ["changed"] },
};

type Group = Record<string, (params?: unknown) => Promise<HostInvokeResult>> & {
  on: (event: string, callback: (payload: unknown) => void) => () => void;
};

/** A bridge that records every call and answers every invoke with `answer`. */
function recordingBridge(answer: HostInvokeResult) {
  const invokes: { capability: string; method: string; params: unknown }[] = [];
  const subscribes: { capability: string; event: string; callback: unknown }[] = [];
  const bridge: UniversalHostBridge = {
    info: async () => ({
      hostKind: "test",
      shellVersion: "0",
      specVersion: "1",
      product: "motion",
    }),
    capabilities: async () => CAPABILITIES_V1.map((definition) => describeCapability(definition)),
    invoke: async <T>(capability: string, method: string, params?: Record<string, unknown>) => {
      invokes.push({ capability, method, params });
      return answer as HostInvokeResult<T>;
    },
    subscribe: (capability, event, callback) => {
      subscribes.push({ capability, event, callback });
      return () => {};
    },
  };
  return { bridge, invokes, subscribes };
}

const groupOf = async (bridge: UniversalHostBridge, id: string): Promise<Group> => {
  const sdk = (await connectShell(bridge)) as unknown as Record<string, Group>;
  const group = sdk[id.slice(0, id.indexOf("@"))];
  if (!group) throw new Error(`no SDK group for ${id}`);
  return group;
};

describe("createShellSdk: every v1 capability", () => {
  const definitions: [string, CapabilityDefinition][] = CAPABILITIES_V1.map((d) => [d.id, d]);

  it("matches the published v1 surface", () => {
    const surface = Object.fromEntries(
      CAPABILITIES_V1.map((d) => [d.id, { methods: [...d.methods], events: [...d.events] }]),
    );
    expect(surface).toEqual(V1_SURFACE);
  });

  it.each(definitions)(
    "%s: each method invokes the bridge with the params as given",
    async (id, definition) => {
      const { bridge, invokes } = recordingBridge(hostOk({ answer: id }));
      const group = await groupOf(bridge, id);
      expect(Object.keys(group).toSorted()).toEqual([...definition.methods, "on"].toSorted());
      for (const method of definition.methods) {
        const params = { probe: `${id} ${method}` };
        await expect(group[method]?.(params)).resolves.toEqual(hostOk({ answer: id }));
        expect(invokes.at(-1)).toEqual({ capability: id, method, params });
        expect(invokes.at(-1)?.params).toBe(params);
      }
      expect(invokes).toHaveLength(definition.methods.length);
    },
  );

  it.each(definitions)("%s: failures come back unchanged", async (id, definition) => {
    const failure = hostErr("POLICY_DENIED", `${id} refused`, { reason: "test" });
    const { bridge } = recordingBridge(failure);
    const group = await groupOf(bridge, id);
    for (const method of definition.methods) {
      await expect(group[method]?.({})).resolves.toEqual(failure);
    }
  });

  it.each(definitions)("%s: each event subscribes through the bridge", async (id, definition) => {
    const { bridge, subscribes } = recordingBridge(hostOk(null));
    const group = await groupOf(bridge, id);
    const delivered: unknown[] = [];
    for (const event of definition.events) {
      const callback = (payload: unknown) => delivered.push([event, payload]);
      const off = group.on(event, callback);
      expect(subscribes.at(-1)).toEqual({ capability: id, event, callback: expect.any(Function) });
      const subscribed = subscribes.at(-1)?.callback;
      if (typeof subscribed === "function") subscribed(id === "campaigns@1" ? null : "payload");
      off();
    }
    expect(subscribes).toHaveLength(definition.events.length);
    expect(delivered).toEqual(
      definition.events.map((event) => [event, id === "campaigns@1" ? null : "payload"]),
    );
  });

  it("reaches every capability of the fake shell through typed methods", async () => {
    const host = createFakeHost({ product: "motion" });
    const sdk = await connectShell(host.bridge);
    await expect(sdk.chrome.back({ fallback: "/explore" })).resolves.toEqual(hostOk(null));
    await expect(sdk.chrome.requestSignIn({ mode: "guest" })).resolves.toEqual(
      hostOk({ started: true }),
    );
    await expect(sdk.chrome.setLeaveGuard({ guard: { message: "Unsaved" } })).resolves.toEqual(
      hostOk(null),
    );
    await sdk.projects.setActive({ project: { id: "p_1" } });
    await expect(sdk.projects.getActive()).resolves.toEqual(hostOk({ project: { id: "p_1" } }));
    await expect(sdk.session.readPendingIntent()).resolves.toEqual(hostOk({ intent: null }));
    await expect(sdk.billing.getResolutionCap({})).resolves.toEqual(hostOk({ cap: null }));
    await expect(sdk.i18n.getLocale()).resolves.toEqual(hostOk({ locale: "en" }));
    await expect(sdk.tracking.flush()).resolves.toEqual(hostOk(null));
    const offModels = sdk.models?.on("catalogChanged", () => {});
    offModels?.();
    expect(host.state.chrome.map((call) => call.method)).toEqual(["back", "requestSignIn"]);
  });
});
