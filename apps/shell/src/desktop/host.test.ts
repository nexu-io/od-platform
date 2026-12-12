import { describe, expect, it, vi } from "vitest";
import { PR_PREVIEW_HOST } from "../../../../registry/pr-preview.ts";
import { discoverDesktop, openDesktopPricing } from "./host.ts";

function browserFixture() {
  const info = {
    hostKind: "desktop",
    contractVersion: "1.0.0",
    platform: "darwin",
    activeStudioUrl: "https://od.example.test/alpha",
  };
  const descriptors = [
    {
      name: "window",
      version: "1.0.0",
      status: "available",
      methods: ["openExternal"],
      events: ["focus"],
    },
    { name: "account", version: "2.0.0", status: "available", methods: ["startBrowserLogin"] },
    { name: "preferences", version: "1.0.0", status: "degraded", methods: ["set"] },
  ];
  const stop = vi.fn<() => void>();
  const bridge = {
    info: vi.fn<() => Promise<typeof info>>(async () => info),
    capabilities: vi.fn<() => Promise<typeof descriptors>>(async () => descriptors),
    invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
      ok: true,
      data: { ok: true },
    })),
    subscribe: vi.fn<(...args: unknown[]) => () => void>(() => stop),
  };
  const browser = {
    __OPENMOTION_HOST__: bridge,
    location: { origin: "https://od.example.test" },
    parent: {},
  };
  browser.parent = browser;
  return { browser: browser as unknown as Window, bridge, info, descriptors, stop };
}

describe("native discovery", () => {
  it("never reads the bridge on the reserved PR preview host", async () => {
    const { browser, bridge } = browserFixture();
    Object.assign(browser.location, { origin: `https://${PR_PREVIEW_HOST}` });
    const readBridge = vi.fn<() => unknown>(() => bridge);
    Object.defineProperty(browser, "__OPENMOTION_HOST__", { get: readBridge });
    Object.defineProperty(browser, "__OD_HOST__", { get: readBridge });
    expect(await discoverDesktop(browser)).toBeUndefined();
    expect(readBridge).not.toHaveBeenCalled();
  });

  it("prefers the platform runtime global over the legacy alias", async () => {
    const { browser, bridge } = browserFixture();
    const legacy = browserFixture().bridge;
    Reflect.set(browser, "__OPENMOTION_HOST__", legacy);
    Reflect.set(browser, "__OD_HOST__", bridge);
    expect(await discoverDesktop(browser)).toBeDefined();
    expect(bridge.info).toHaveBeenCalledOnce();
    expect(legacy.info).not.toHaveBeenCalled();
  });

  it("gates methods and events by negotiated major, availability and descriptor membership", async () => {
    const { browser, bridge, stop } = browserFixture();
    const host = (await discoverDesktop(browser))!;
    expect(host.hasMethod("window", "openExternal")).toBe(true);
    expect(host.hasMethod("window", "close")).toBe(false);
    expect(host.hasMethod("account", "startBrowserLogin")).toBe(false);
    expect(host.hasMethod("preferences", "set")).toBe(false);
    expect(await host.invoke("account", "startBrowserLogin")).toBeUndefined();
    expect(bridge.invoke).not.toHaveBeenCalled();
    const listener = vi.fn<(payload: unknown) => void>();
    expect(host.subscribe("window", "deepLink", listener)).toBeUndefined();
    host.subscribe("window", "focus", listener)?.();
    expect(bridge.subscribe).toHaveBeenCalledExactlyOnceWith("window", "focus", listener);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it.each([
    { hostKind: "connect-script" },
    { contractVersion: "2.0.0" },
    { platform: "unknown" },
    { activeStudioUrl: "https://other.example.test/" },
  ])("falls back for incompatible info %j", async (change) => {
    const { browser, info, bridge } = browserFixture();
    Object.assign(info, change);
    expect(await discoverDesktop(browser)).toBeUndefined();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it("falls back for absent, shape-only and incompatible window capability", async () => {
    const { browser, descriptors, bridge } = browserFixture();
    descriptors[0]!.status = "unavailable";
    expect(await discoverDesktop(browser)).toBeUndefined();
    bridge.info.mockResolvedValueOnce(undefined as never);
    expect(await discoverDesktop(browser)).toBeUndefined();
    Reflect.deleteProperty(browser, "__OPENMOTION_HOST__");
    expect(await discoverDesktop(browser)).toBeUndefined();
  });

  it("bounds discovery latency and handles failed calls without opening another browser", async () => {
    vi.useFakeTimers();
    try {
      const { browser, bridge } = browserFixture();
      bridge.info.mockImplementationOnce(() => new Promise(() => {}));
      const discovery = discoverDesktop(browser);
      await vi.advanceTimersByTimeAsync(1500);
      expect(await discovery).toBeUndefined();
      const host = (await discoverDesktop(browser))!;
      bridge.invoke.mockResolvedValueOnce({ ok: false, error: { code: "POLICY_DENIED" } });
      expect(await openDesktopPricing(host, "https://pricing.example.test/")).toBe(false);
      bridge.invoke.mockResolvedValueOnce({ ok: true, data: { ok: false } });
      expect(await openDesktopPricing(host, "https://pricing.example.test/")).toBe(false);
      bridge.invoke.mockRejectedValueOnce(new Error("native unavailable"));
      expect(await openDesktopPricing(host, "https://pricing.example.test/")).toBe(false);
      expect(await openDesktopPricing(host, "https://pricing.example.test/")).toBe(true);
      expect(bridge.invoke).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
