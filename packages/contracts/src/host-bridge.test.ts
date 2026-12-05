import { afterEach, describe, expect, it, vi } from "vitest";
import { hostErr, hostOk, isHostInvokeResult, type HostInvokeResult } from "./bridge.ts";
import {
  createHostBridge,
  provideCapability,
  type BridgeCall,
  type HostCapabilityProvider,
} from "./host-bridge.ts";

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

function pendingCalls() {
  const signals: (AbortSignal | undefined)[] = [];
  const response = Promise.withResolvers<HostInvokeResult>();
  const host = setup([
    {
      ...echo,
      methods: {
        wait: (_params, context) => {
          signals.push(context.signal);
          return response.promise;
        },
      },
    },
  ]);
  return { host, signals, response };
}

describe("createHostBridge: cancellation", () => {
  afterEach(() => vi.useRealTimers());

  it("skips a handler when its caller has already aborted", async () => {
    const { host, signals } = pendingCalls();
    const signal = AbortSignal.abort("caller stopped");
    await expect(
      host.bridge.invoke("echo@1", "wait", undefined, { signal }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "ABORTED" },
    });
    expect(signals).toHaveLength(0);
  });

  it("aborts only the matching invocation and tolerates a late handler rejection", async () => {
    const { host, signals, response } = pendingCalls();
    const caller = new AbortController();
    const first = host.bridge.invoke("echo@1", "wait", undefined, { signal: caller.signal });
    const second = host.bridge.invoke("echo@1", "wait");
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
    caller.abort();
    await expect(first).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    response.reject(new Error("late provider rejection"));
    await expect(second).resolves.toMatchObject({ ok: false, error: { code: "INTERNAL_ERROR" } });
  });

  it("times out a stalled handler and aborts its signal", async () => {
    vi.useFakeTimers();
    const { host, signals } = pendingCalls();
    const pending = host.bridge.invoke("echo@1", "wait", undefined, { timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(49);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
    expect(signals[0]?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves deadlines longer than one platform timer can represent", async () => {
    vi.useFakeTimers();
    const { host, signals } = pendingCalls();
    const timeoutMs = 2_147_483_650;
    const pending = host.bridge.invoke("echo@1", "wait", undefined, { timeoutMs });
    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
  });

  it("removes cancellation and timer hooks when the handler finishes", async () => {
    vi.useFakeTimers();
    const { host, signals, response } = pendingCalls();
    const caller = new AbortController();
    const pending = host.bridge.invoke("echo@1", "wait", undefined, {
      signal: caller.signal,
      timeoutMs: 100,
    });
    response.resolve(hostOk(null));
    await expect(pending).resolves.toEqual(hostOk(null));
    caller.abort();
    host.dispose?.();
    expect(signals[0]?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("disposes all calls and subscriptions and refuses new ones", async () => {
    const { host, signals } = pendingCalls();
    const first = host.bridge.invoke("echo@1", "wait");
    const second = host.bridge.invoke("echo@1", "wait");
    const heard = vi.fn<(payload: unknown) => void>();
    const off = host.bridge.subscribe("echo@1", "ping", heard);
    host.dispose?.();
    host.dispose?.();
    off();
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { ok: false, error: { code: "ABORTED" } },
      { ok: false, error: { code: "ABORTED" } },
    ]);
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
    await expect(host.bridge.invoke("echo@1", "wait")).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });
    host.bridge.subscribe("echo@1", "ping", heard);
    expect(host.activeSubscriptions()).toBe(0);
    expect(host.emit("echo@1", "ping", null)).toBe(0);
    expect(heard).not.toHaveBeenCalled();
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

/** True when `value` holds a function anywhere, at any depth. */
function holdsFunction(value: unknown): boolean {
  if (typeof value === "function") return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(holdsFunction);
}

/** A function a handler might put in an error's details. */
const retry = () => "called";

describe("createHostBridge: error results cross as a copy", () => {
  it("refuses an error result that holds a function, so the product never gets it", async () => {
    const host = setup([
      { id: "fail@1", methods: { fail: () => hostErr("CONFLICT", "taken", { retry }) } },
    ]);
    const result = await host.bridge.invoke("fail@1", "fail");
    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL_ERROR" } });
    expect(holdsFunction(result)).toBe(false);
  });

  it("hands the product a copy of the error, never the handler's objects", async () => {
    const details = { items: [1] };
    const failure = hostErr("CONFLICT", "taken", details);
    const host = setup([{ id: "fail@1", methods: { fail: () => failure } }]);
    const result = await host.bridge.invoke("fail@1", "fail");
    expect(result).toEqual({
      ok: false,
      error: { code: "CONFLICT", message: "taken", details: { items: [1] } },
    });
    if (result.ok) throw new Error("expected a failure");
    expect(result).not.toBe(failure);
    expect(result.error).not.toBe(failure.error);
    expect(result.error.details).not.toBe(details);
    (result.error.details as { items: number[] }).items.push(2);
    expect(details).toEqual({ items: [1] });
  });

  it("drops fields of an error result outside the contract", async () => {
    const host = setup([
      {
        id: "fail@1",
        methods: {
          fail: () =>
            ({
              ok: false,
              error: { code: "BUSY", message: "later" },
              handler: () => {},
            }) as unknown as HostInvokeResult,
        },
      },
    ]);
    await expect(host.bridge.invoke("fail@1", "fail")).resolves.toEqual({
      ok: false,
      error: { code: "BUSY", message: "later" },
    });
  });
});

describe("createHostBridge: onCall gets copies", () => {
  it("records a copy of the params and of the result, not the objects in use", async () => {
    const calls: BridgeCall[] = [];
    const { bridge } = createHostBridge({ info, providers: [echo], onCall: (c) => calls.push(c) });
    const params = { items: [1] };
    const result = await bridge.invoke<{ items: number[] }>("echo@1", "echo", params);
    const [call] = calls;
    if (call?.kind !== "invoke") throw new Error("expected an invoke call");
    expect(call.params).toEqual({ items: [1] });
    expect(call.params).not.toBe(params);
    params.items.push(2);
    expect(call.params).toEqual({ items: [1] });
    (call.params as { items: number[] }).items.push(9);
    expect(params.items).toEqual([1, 2]);
    expect(call.result).toEqual({ ok: true, data: { items: [1] } });
    expect(call.result).not.toBe(result);
    if (result.ok) result.data.items.push(3);
    expect(call.result).toEqual({ ok: true, data: { items: [1] } });
  });

  it("records no params, rather than the product's object, when they are not JSON", async () => {
    const calls: BridgeCall[] = [];
    const { bridge } = createHostBridge({ info, providers: [echo], onCall: (c) => calls.push(c) });
    const params = { callback: () => {} };
    await expect(bridge.invoke("echo@1", "echo", params)).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
    expect(calls).toEqual([expect.objectContaining({ kind: "invoke", params: undefined })]);
  });
});

/** `levels` objects nested in each other: `{ a: { a: … { a: null } } }`. */
function nested(levels: number): Record<string, unknown> {
  let value: Record<string, unknown> = { a: null };
  for (let level = 1; level < levels; level += 1) value = { a: value };
  return value;
}

describe("createHostBridge: only JSON data, read once and within limits", () => {
  const { bridge } = setup([echo]);
  const code = async (params: Record<string, unknown>) => {
    const result = await bridge.invoke("echo@1", "echo", params);
    return result.ok ? "ok" : result.error.code;
  };

  it("refuses a sparse array in params", async () => {
    const list = [1, 2];
    list.length = 3;
    expect(await code({ list })).toBe("INVALID_PARAMS");
  });

  it("refuses a getter in params without calling it", async () => {
    let reads = 0;
    const params = {
      get when() {
        reads += 1;
        // Answers JSON to a check, something else afterwards.
        return reads === 1 ? 1 : () => {};
      },
    };
    expect(await code(params)).toBe("INVALID_PARAMS");
    expect(reads).toBe(0);
  });

  it("refuses params nested deeper than 64 levels, or larger than 8 MiB of JSON text", async () => {
    expect(await code(nested(64))).toBe("ok");
    expect(await code(nested(65))).toBe("INVALID_PARAMS");
    expect(await code(nested(100_000))).toBe("INVALID_PARAMS");
    const limit = 8 * 1024 * 1024;
    expect(await code({ s: "x".repeat(limit - 8) })).toBe("ok");
    expect(await code({ s: "x".repeat(limit - 7) })).toBe("INVALID_PARAMS");
  });

  it("keeps the size limit when an array proxy in params answers a length that is not one", async () => {
    let calls = 0;
    const take = () => {
      calls += 1;
      return hostOk(null);
    };
    const host = setup([{ id: "sink@1", methods: { take } }]);
    const list = new Proxy([], {
      get: (target, key, receiver) =>
        key === "length" ? Number.NaN : Reflect.get(target, key, receiver),
    });
    const params = { list, s: "x".repeat(9 * 1024 * 1024) };
    await expect(host.bridge.invoke("sink@1", "take", params)).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
    expect(calls).toBe(0);
  });

  it("refuses results and event payloads past the limits", async () => {
    const host = setup([
      { id: "big@1", methods: { deep: () => hostOk(nested(65)) }, events: ["ping"] },
    ]);
    await expect(host.bridge.invoke("big@1", "deep")).resolves.toMatchObject({
      ok: false,
      error: { code: "INTERNAL_ERROR" },
    });
    host.bridge.subscribe("big@1", "ping", () => {});
    expect(() => host.emit("big@1", "ping", nested(65))).toThrow(TypeError);
    const sparse = [1];
    sparse.length = 2;
    expect(() => host.emit("big@1", "ping", { sparse })).toThrow(TypeError);
  });
});
