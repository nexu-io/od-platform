import { describe, expect, it, vi } from "vitest";
import { chromeProvider, type ChromeHost } from "./chrome.ts";
import { placeholderProviders } from "./placeholders.ts";
import { createProductBridge, offerOf, SHELL_KIND, SHELL_VERSION } from "./product-bridge.ts";

function host() {
  return {
    navigate: vi.fn<ChromeHost["navigate"]>(),
    back: vi.fn<ChromeHost["back"]>(),
    setTitle: vi.fn<ChromeHost["setTitle"]>(),
    setLeaveGuard: vi.fn<ChromeHost["setLeaveGuard"]>(),
  } satisfies ChromeHost;
}

function bridgeWith(chrome: ChromeHost, product = "alpha") {
  return createProductBridge(product, [...placeholderProviders("en"), chromeProvider(chrome)]);
}

describe("createProductBridge", () => {
  it("identifies the shell and the product it is bound to", async () => {
    const { bridge } = bridgeWith(host());
    await expect(bridge.info()).resolves.toMatchObject({
      hostKind: SHELL_KIND,
      shellVersion: SHELL_VERSION,
      product: "alpha",
    });
  });

  it("releases what the product left subscribed when it closes, and refuses calls after", async () => {
    const chrome = host();
    const product = bridgeWith(chrome);
    const heard = vi.fn<(payload: unknown) => void>();
    const off = product.bridge.subscribe("chrome@1", "leaveRequested", heard);
    product.bridge.subscribe("chrome@1", "leaveRequested", heard);
    off();
    off();
    expect(product.emit("chrome@1", "leaveRequested", { reason: "navigate" })).toBe(1);
    expect(product.close()).toBe(1);
    expect(product.activeSubscriptions()).toBe(0);
    expect(product.emit("chrome@1", "leaveRequested", { reason: "navigate" })).toBe(0);
    expect(heard).toHaveBeenCalledOnce();

    const late = await product.bridge.invoke("chrome@1", "navigate", { to: "/beta" });
    expect(late).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
    expect(chrome.navigate).not.toHaveBeenCalled();
    product.bridge.subscribe("chrome@1", "leaveRequested", heard)();
    expect(product.activeSubscriptions()).toBe(0);
  });

  it("aborts in-flight calls when the product's bridge closes", async () => {
    let signal: AbortSignal | undefined;
    const product = createProductBridge("alpha", [
      {
        id: "test@1",
        methods: {
          wait: (_params, context) => {
            signal = context.signal;
            return new Promise(() => {});
          },
        },
      },
    ]);
    const pending = product.bridge.invoke("test@1", "wait");
    product.close();
    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
    expect(signal?.aborted).toBe(true);
  });
});

describe("offerOf", () => {
  it("offers chrome@1 as available and every B2a placeholder as degraded", () => {
    const offer = offerOf([...placeholderProviders("en"), chromeProvider(host())]);
    const statuses = Object.fromEntries(offer.capabilities.map((c) => [c.name, c.status]));
    expect(statuses).toEqual({
      session: "degraded",
      billing: "degraded",
      tracking: "degraded",
      i18n: "degraded",
      storage: "degraded",
      projects: "degraded",
      events: "degraded",
      chrome: "available",
    });
    expect(offer.capabilities.every((c) => c.version.startsWith("1."))).toBe(true);
  });
});

describe("placeholder providers", () => {
  it("answer with fixed values or UNSUPPORTED, never by throwing", async () => {
    const { bridge } = bridgeWith(host());
    await expect(bridge.invoke("session@1", "getAccount")).resolves.toEqual({
      ok: true,
      data: { state: "unavailable" },
    });
    await expect(bridge.invoke("storage@1", "set", { key: "k", value: 1 })).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });
    await expect(bridge.invoke("i18n@1", "getLocale")).resolves.toEqual({
      ok: true,
      data: { locale: "en" },
    });
    await expect(bridge.invoke("i18n@1", "setLocale", { locale: "ja" })).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
  });

  it("deliver a product's events to its own subscribers, only under its namespace", async () => {
    const { bridge } = bridgeWith(host());
    const heard = vi.fn<(payload: unknown) => void>();
    bridge.subscribe("events@1", "alpha:saved", heard);
    await expect(
      bridge.invoke("events@1", "publish", { topic: "alpha:saved", payload: { id: 1 } }),
    ).resolves.toEqual({ ok: true, data: { delivered: 1 } });
    expect(heard).toHaveBeenCalledWith({ id: 1 });
    await expect(
      bridge.invoke("events@1", "publish", { topic: "beta:saved" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "POLICY_DENIED" } });
    await expect(bridge.invoke("events@1", "publish", { topic: "saved" })).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
  });
});

describe("chromeProvider", () => {
  it("navigates only to in-app paths", async () => {
    const chrome = host();
    const { bridge } = bridgeWith(chrome);
    await expect(bridge.invoke("chrome@1", "navigate", { to: "/beta/settings" })).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(chrome.navigate).toHaveBeenCalledWith("/beta/settings", { replace: false });
    for (const to of ["https://evil.example/", "//evil.example/", "beta", "/a\\b"]) {
      await expect(bridge.invoke("chrome@1", "navigate", { to })).resolves.toMatchObject({
        ok: false,
        error: { code: "INVALID_PARAMS" },
      });
    }
    expect(chrome.navigate).toHaveBeenCalledOnce();
  });

  it("goes back with a checked fallback", async () => {
    const chrome = host();
    const { bridge } = bridgeWith(chrome);
    await bridge.invoke("chrome@1", "back", {});
    await bridge.invoke("chrome@1", "back", { fallback: "/alpha" });
    await expect(
      bridge.invoke("chrome@1", "back", { fallback: "https://evil.example/" }),
    ).resolves.toMatchObject({ ok: false });
    expect(chrome.back.mock.calls).toEqual([["/"], ["/alpha"]]);
  });

  it("sets the title and the leave guard, checking their shape", async () => {
    const chrome = host();
    const { bridge } = bridgeWith(chrome);
    await bridge.invoke("chrome@1", "setTitle", { title: "Editor" });
    await bridge.invoke("chrome@1", "setTitle", { title: null });
    await expect(bridge.invoke("chrome@1", "setTitle", { title: 3 })).resolves.toMatchObject({
      ok: false,
    });
    expect(chrome.setTitle.mock.calls).toEqual([["Editor"], [null]]);

    await bridge.invoke("chrome@1", "setLeaveGuard", { guard: { message: "Unsaved", extra: 1 } });
    await bridge.invoke("chrome@1", "setLeaveGuard", { guard: null });
    await expect(
      bridge.invoke("chrome@1", "setLeaveGuard", { guard: { message: "" } }),
    ).resolves.toMatchObject({ ok: false });
    expect(chrome.setLeaveGuard.mock.calls).toEqual([[{ message: "Unsaved" }], [null]]);
  });

  it("leaves settings and sign-in to later milestones", async () => {
    const { bridge } = bridgeWith(host());
    await expect(bridge.invoke("chrome@1", "openSettings", {})).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });
    await expect(
      bridge.invoke("chrome@1", "requestSignIn", { returnTo: "/alpha" }),
    ).resolves.toEqual({ ok: true, data: { started: false } });
  });
});
