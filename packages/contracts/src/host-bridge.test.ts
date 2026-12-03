import { afterEach, describe, expect, it, vi } from "vitest";
import { hostErr, hostOk, isHostInvokeResult, type HostInvokeResult } from "./bridge.ts";
import { createHostBridge, provideCapability, type HostCapabilityProvider } from "./host-bridge.ts";

const info = { hostKind: "test", shellVersion: "0", specVersion: "1", product: "motion" };

function setup(providers: HostCapabilityProvider[]) {
  return createHostBridge({ info, providers });
}

const echo: HostCapabilityProvider = {
  id: "echo@1",
  methods: {
    echo: (params) => hostOk(params),
    throws: () => {
      throw new Error("boom");
    },
    rejects: async () => {
      throw new Error("async boom");
    },
    throwsString: () => {
      throw "plain";
    },
    malformed: () => ({ ok: "yes" }) as unknown as HostInvokeResult,
    notJson: () => hostOk({ when: new Date(0) }),
    denied: () => hostErr("POLICY_DENIED", "no"),
  },
  events: ["ping"],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createHostBridge: invoke never throws", () => {
  const { bridge } = setup([echo, { ...echo, id: "off@1", status: "unavailable" }]);

  const cases: [string, () => Promise<HostInvokeResult>, string][] = [
    ["unknown capability", () => bridge.invoke("nope@1", "echo"), "UNSUPPORTED"],
    ["bare capability name", () => bridge.invoke("echo", "echo"), "UNSUPPORTED"],
    ["unavailable capability", () => bridge.invoke("off@1", "echo"), "UNSUPPORTED"],
    ["unknown method", () => bridge.invoke("echo@1", "missing"), "UNSUPPORTED"],
    ["inherited method name", () => bridge.invoke("echo@1", "toString"), "UNSUPPORTED"],
    ["prototype method name", () => bridge.invoke("echo@1", "__proto__"), "UNSUPPORTED"],
    [
      "non-string arguments",
      () => bridge.invoke(42 as unknown as string, null as unknown as string),
      "UNSUPPORTED",
    ],
    [
      "function in params",
      () => bridge.invoke("echo@1", "echo", { callback: () => {} }),
      "INVALID_PARAMS",
    ],
    ["Date in params", () => bridge.invoke("echo@1", "echo", { at: new Date() }), "INVALID_PARAMS"],
    ["bigint in params", () => bridge.invoke("echo@1", "echo", { n: 1n }), "INVALID_PARAMS"],
    ["NaN in params", () => bridge.invoke("echo@1", "echo", { n: Number.NaN }), "INVALID_PARAMS"],
    [
      "array as params",
      () => bridge.invoke("echo@1", "echo", [] as unknown as Record<string, unknown>),
      "INVALID_PARAMS",
    ],
    [
      "cyclic params",
      () => {
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        return bridge.invoke("echo@1", "echo", cyclic);
      },
      "INVALID_PARAMS",
    ],
    ["handler throws", () => bridge.invoke("echo@1", "throws"), "INTERNAL_ERROR"],
    ["handler rejects", () => bridge.invoke("echo@1", "rejects"), "INTERNAL_ERROR"],
    ["handler throws a string", () => bridge.invoke("echo@1", "throwsString"), "INTERNAL_ERROR"],
    ["malformed result", () => bridge.invoke("echo@1", "malformed"), "INTERNAL_ERROR"],
    ["non-JSON result", () => bridge.invoke("echo@1", "notJson"), "INTERNAL_ERROR"],
    ["handler error result", () => bridge.invoke("echo@1", "denied"), "POLICY_DENIED"],
  ];

  it.each(cases)("%s resolves to a failure (%#)", async (_name, call, code) => {
    let result: HostInvokeResult | undefined;
    expect(() => {
      void call().then((value) => {
        result = value;
      });
    }).not.toThrow();
    await vi.waitFor(() => expect(result).toBeDefined());
    expect(isHostInvokeResult(result)).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { code } });
  });

  it("returns JSON data on success", async () => {
    await expect(
      bridge.invoke("echo@1", "echo", { a: [1, "b", null], c: { d: true } }),
    ).resolves.toEqual({
      ok: true,
      data: { a: [1, "b", null], c: { d: true } },
    });
  });

  it("allows undefined properties and missing params", async () => {
    await expect(bridge.invoke("echo@1", "echo", { a: undefined })).resolves.toMatchObject({
      ok: true,
    });
    await expect(bridge.invoke("echo@1", "echo")).resolves.toEqual({ ok: true, data: {} });
  });
});

describe("createHostBridge: subscriptions", () => {
  it("delivers events and stops after unsubscribe", () => {
    const host = setup([echo]);
    const seen: unknown[] = [];
    const unsubscribe = host.bridge.subscribe("echo@1", "ping", (payload) => seen.push(payload));
    expect(host.activeSubscriptions()).toBe(1);
    expect(host.emit("echo@1", "ping", { n: 1 })).toBe(1);
    unsubscribe();
    unsubscribe();
    expect(host.emit("echo@1", "ping", { n: 2 })).toBe(0);
    expect(seen).toEqual([{ n: 1 }]);
    expect(host.activeSubscriptions()).toBe(0);
  });

  it("returns an inert unsubscribe for unknown capabilities, events and bad callbacks", () => {
    const host = setup([echo]);
    expect(() => host.bridge.subscribe("nope@1", "ping", () => {})()).not.toThrow();
    expect(() => host.bridge.subscribe("echo@1", "pong", () => {})()).not.toThrow();
    expect(() =>
      host.bridge.subscribe("echo@1", "ping", "x" as unknown as (payload: unknown) => void)(),
    ).not.toThrow();
    expect(host.activeSubscriptions()).toBe(0);
  });

  it("keeps delivering when one subscriber throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const host = setup([echo]);
    const seen: unknown[] = [];
    host.bridge.subscribe("echo@1", "ping", () => {
      throw new Error("subscriber bug");
    });
    host.bridge.subscribe("echo@1", "ping", (payload) => seen.push(payload));
    expect(() => host.emit("echo@1", "ping", "hi")).not.toThrow();
    expect(seen).toEqual(["hi"]);
    expect(error).toHaveBeenCalledOnce();
  });

  it("accepts dynamic events through acceptEvent, and survives a throwing acceptEvent", () => {
    const host = setup([
      { id: "topics@1", methods: {}, acceptEvent: (event) => event.startsWith("motion:") },
      {
        id: "broken@1",
        methods: {},
        acceptEvent: () => {
          throw new Error("bug");
        },
      },
    ]);
    host.bridge.subscribe("topics@1", "motion:saved", () => {});
    host.bridge.subscribe("topics@1", "game:saved", () => {});
    expect(() => host.bridge.subscribe("broken@1", "x", () => {})).not.toThrow();
    expect(host.activeSubscriptions()).toBe(1);
  });

  it("does not let a stale unsubscribe remove a newer subscription", () => {
    const host = setup([echo]);
    const first = host.bridge.subscribe("echo@1", "ping", () => {});
    first();
    const seen: unknown[] = [];
    host.bridge.subscribe("echo@1", "ping", (payload) => seen.push(payload));
    first();
    expect(host.emit("echo@1", "ping", 1)).toBe(1);
    expect(seen).toEqual([1]);
  });
});

describe("createHostBridge: data crosses as a copy", () => {
  it("copies params, results and event payloads", async () => {
    let stored: Record<string, unknown> = {};
    const shared = { items: [1] };
    const host = setup([
      {
        id: "store@1",
        methods: {
          put: (params) => {
            stored = params;
            return hostOk(null);
          },
          read: () => hostOk(shared),
        },
        events: ["changed"],
      },
    ]);
    const params = { items: [1] };
    await host.bridge.invoke("store@1", "put", params);
    params.items.push(2);
    expect(stored).toEqual({ items: [1] });

    const read = await host.bridge.invoke<{ items: number[] }>("store@1", "read");
    if (read.ok) read.data.items.push(3);
    expect(shared).toEqual({ items: [1] });

    const payloads: { items: number[] }[] = [];
    host.bridge.subscribe("store@1", "changed", (payload) => {
      const typed = payload as { items: number[] };
      typed.items.push(9);
      payloads.push(typed);
    });
    host.bridge.subscribe("store@1", "changed", (payload) => payloads.push(payload as never));
    host.emit("store@1", "changed", shared);
    expect(payloads).toEqual([{ items: [1, 9] }, { items: [1] }]);
    expect(shared).toEqual({ items: [1] });
  });

  it("refuses to emit payloads that are not JSON", () => {
    const host = setup([echo]);
    expect(() => host.emit("echo@1", "ping", { at: new Date() })).toThrow(TypeError);
  });
});

describe("createHostBridge: descriptors and setup", () => {
  it("describes providers as name, version, status, methods and events", async () => {
    const host = setup([
      provideCapability("tracking@1", {
        track: () => hostOk({ accepted: true }),
        flush: () => hostOk(null),
      }),
      { ...echo, id: "echo@2", version: "2.3.0", status: "degraded", reason: "slow" },
    ]);
    await expect(host.bridge.capabilities()).resolves.toEqual([
      {
        name: "tracking",
        version: "1.0.0",
        status: "available",
        methods: ["track", "flush"],
        events: [],
      },
      {
        name: "echo",
        version: "2.3.0",
        status: "degraded",
        reason: "slow",
        methods: Object.keys(echo.methods),
        events: ["ping"],
      },
    ]);
    await expect(host.bridge.info()).resolves.toEqual(info);
  });

  it("rejects malformed provider ids and mismatched versions at setup", () => {
    expect(() => setup([{ id: "Echo@1", methods: {} }])).toThrow(TypeError);
    expect(() => setup([{ id: "echo@1", version: "2.0.0", methods: {} }])).toThrow(TypeError);
  });

  it("reports every call to onCall and ignores observer errors", async () => {
    const calls: string[] = [];
    const { bridge } = createHostBridge({
      info,
      providers: [echo],
      onCall: (call) => {
        calls.push(call.kind);
        throw new Error("observer bug");
      },
    });
    await bridge.info();
    await bridge.capabilities();
    await expect(bridge.invoke("echo@1", "echo")).resolves.toMatchObject({ ok: true });
    bridge.subscribe("echo@1", "ping", () => {});
    expect(calls).toEqual(["info", "capabilities", "invoke", "subscribe"]);
  });
});
