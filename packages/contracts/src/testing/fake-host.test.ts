import { describe, expect, it, vi } from "vitest";
import { hostOk } from "../bridge.ts";
import { STORAGE_KEY_PREFIX, storageKey } from "../capabilities/storage.ts";
import type { ProductManifest } from "../manifest.ts";
import { negotiate } from "../negotiate.ts";
import { productBinding } from "../product-binding.ts";
import type { ChromeV1 } from "../capabilities/chrome.ts";
import { createFakeHost, requestFakeLeave } from "./index.ts";

describe("fake host: compatibility additions", () => {
  it("migrates allowed legacy values once, preserving existing values and the original keys", async () => {
    const storage = {
      local: new Map([
        ["old draft", "initial"],
        ["old-existing", "stale"],
        [storageKey("alpha", "existing", 2), "current"],
        ["unlisted", "private"],
        [storageKey("another", "prefs"), "other product"],
      ]),
      session: new Map([["old:recovery:123", "recovery"]]),
    };
    const options = {
      product: "alpha",
      storageSchemaVersion: 2,
      state: { storage },
      legacyKeys: [
        { key: "draft", legacy: "old draft" },
        { key: "existing", legacy: "old-existing" },
        { key: "recovery:*", legacy: "old:recovery:*", area: "session" },
        { key: "other*", legacy: "od*" },
      ] satisfies NonNullable<Parameters<typeof createFakeHost>[0]["legacyKeys"]>,
    };
    const { bridge } = createFakeHost(options);
    const get = (key: string, area?: string) => bridge.invoke("storage@1", "get", { key, area });
    await expect(get("draft")).resolves.toEqual(hostOk({ value: "initial" }));
    expect(storage.local.get(storageKey("alpha", "draft", 2))).toBe("initial");
    expect(storage.local.get("old draft")).toBe("initial");
    await expect(get("existing")).resolves.toEqual(hostOk({ value: "current" }));
    await expect(get("unlisted")).resolves.toEqual(hostOk({ value: null }));
    await expect(get("other.another.v1.prefs")).resolves.toEqual(hostOk({ value: null }));
    await expect(get("recovery:123")).resolves.toEqual(hostOk({ value: null }));
    await expect(get("recovery:123", "session")).resolves.toEqual(hostOk({ value: "recovery" }));
    expect(storage.session.get(storageKey("alpha", "recovery:123", 2))).toBe("recovery");
    expect(storage.session.get("old:recovery:123")).toBe("recovery");

    await bridge.invoke("storage@1", "remove", { key: "draft" });
    await bridge.invoke("storage@1", "remove", { key: "existing" });
    const remounted = createFakeHost(options);
    for (const key of ["draft", "existing"]) {
      await expect(remounted.bridge.invoke("storage@1", "get", { key })).resolves.toEqual(
        hostOk({ value: null }),
      );
    }
  });

  it("waits for a pending leave request and isolates the named and default slots", async () => {
    vi.useFakeTimers();
    try {
      const host = createFakeHost({ product: "alpha" });
      const { bridge } = host;
      const guard = { message: "Saving" };
      await bridge.invoke("chrome@1", "setLeaveGuard", { guard });
      await bridge.invoke("chrome@1", "setLeaveGuard", { guard, id: "nested" });
      const requests: ChromeV1["events"]["leaveRequested"][] = [];
      bridge.subscribe("chrome@1", "leaveRequested", (payload) =>
        requests.push(payload as ChromeV1["events"]["leaveRequested"]),
      );
      const leave = requestFakeLeave(host, "navigate");
      await bridge.invoke("chrome@1", "setLeaveGuard", { guard: null });
      expect(host.state.leaveGuard).toBeNull();
      expect(host.state.leaveGuards?.get("nested")).toEqual(guard);
      expect(vi.getTimerCount()).toBe(1);
      const request = requests[0];
      expect(request).toEqual({ reason: "navigate", requestId: expect.any(String) });
      const confirm = () =>
        bridge.invoke("chrome@1", "confirmLeave", { requestId: request?.requestId });
      await expect(confirm()).resolves.toEqual(hostOk(null));
      await expect(leave).resolves.toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await expect(confirm()).resolves.toMatchObject({ ok: false, error: { code: "CONFLICT" } });

      const next = requestFakeLeave(host, "unmount", 10);
      await vi.advanceTimersByTimeAsync(10);
      await expect(next).resolves.toBe(false);
      expect(requests[1]?.requestId).not.toBe(request?.requestId);
      await expect(
        bridge.invoke("chrome@1", "confirmLeave", {
          requestId: requests[1]?.requestId,
        }),
      ).resolves.toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("fake host: storage@1", () => {
  it("writes every key as od.<product>.v<schemaVersion>.<key>", async () => {
    const host = createFakeHost({ product: "motion" });
    await host.bridge.invoke("storage@1", "set", { key: "drafts", value: "{}" });
    await host.bridge.invoke("storage@1", "set", { key: "recovery", value: "1", area: "session" });
    expect([...host.state.storage.local.keys()]).toEqual(["od.motion.v1.drafts"]);
    expect([...host.state.storage.session.keys()]).toEqual(["od.motion.v1.recovery"]);
    await expect(host.bridge.invoke("storage@1", "get", { key: "drafts" })).resolves.toEqual({
      ok: true,
      data: { value: "{}" },
    });
  });

  it("puts the manifest's schema version in the key, so a new version starts empty", async () => {
    const v1 = createFakeHost({ product: "motion" });
    const v2 = createFakeHost({
      product: "motion",
      storageSchemaVersion: 2,
      state: { storage: v1.state.storage },
    });
    await v1.bridge.invoke("storage@1", "set", { key: "drafts", value: "old" });
    await v2.bridge.invoke("storage@1", "set", { key: "drafts", value: "new" });
    expect([...v1.state.storage.local]).toEqual([
      ["od.motion.v1.drafts", "old"],
      ["od.motion.v2.drafts", "new"],
    ]);
    expect(storageKey("motion", "drafts")).toBe("od.motion.v1.drafts");
    expect(storageKey("motion", "drafts", 3)).toBe(`${STORAGE_KEY_PREFIX}motion.v3.drafts`);
  });

  it("keeps products apart even when they use the same key", async () => {
    const motion = createFakeHost({ product: "motion" });
    const game = createFakeHost({ product: "game", state: { storage: motion.state.storage } });
    await motion.bridge.invoke("storage@1", "set", { key: "theme", value: "dark" });
    await expect(game.bridge.invoke("storage@1", "get", { key: "theme" })).resolves.toEqual({
      ok: true,
      data: { value: null },
    });
    expect([...motion.state.storage.local.keys()]).toEqual(["od.motion.v1.theme"]);
  });

  it("rejects malformed keys, areas and values", async () => {
    const host = createFakeHost({ product: "motion" });
    for (const params of [
      { key: "", value: "x" },
      { key: "../other.key", value: "x" },
      { key: "a".repeat(129), value: "x" },
      { key: "ok", value: "x", area: "indexeddb" },
      { key: "ok", value: 1 },
    ]) {
      await expect(host.bridge.invoke("storage@1", "set", params)).resolves.toMatchObject({
        ok: false,
        error: { code: "INVALID_PARAMS" },
      });
    }
    await host.bridge.invoke("storage@1", "set", { key: "gone", value: "x" });
    await host.bridge.invoke("storage@1", "remove", { key: "gone" });
    expect(host.state.storage.local.size).toBe(0);
  });
});

describe("fake host: tracking@1", () => {
  const manifest: ProductManifest = {
    specVersion: "1",
    name: "acme",
    version: "0.1.0",
    od: { kind: "product", capabilities: ["tracking@1"], tracking: { product: "acme-web" } },
  };

  it("records each event with the product id from the manifest, which the product cannot set", async () => {
    const { product, trackingProduct } = productBinding(manifest);
    const host = createFakeHost({ product, trackingProduct });
    await expect(
      host.bridge.invoke("tracking@1", "track", { event: "editor_opened" }),
    ).resolves.toEqual({ ok: true, data: { accepted: true } });
    await host.bridge.invoke("tracking@1", "track", {
      event: "export_done",
      properties: { format: "mp4" },
      product: "spoofed",
    });
    expect(host.state.tracked[0]?.product).toBe(manifest.od.tracking?.product);
    expect(host.state.tracked).toEqual([
      { event: "editor_opened", product: "acme-web" },
      { event: "export_done", properties: { format: "mp4" }, product: "acme-web" },
    ]);
  });

  it("falls back to the bound product and rejects events without a name", async () => {
    const host = createFakeHost({ product: "motion" });
    await host.bridge.invoke("tracking@1", "track", { event: "opened" });
    expect(host.state.tracked).toEqual([{ event: "opened", product: "motion" }]);
    await expect(host.bridge.invoke("tracking@1", "track", { event: "" })).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
    await expect(host.bridge.invoke("tracking@1", "flush")).resolves.toEqual({
      ok: true,
      data: null,
    });
  });
});

describe("fake host: session@1", () => {
  it("returns the account and forwards accountChanged", async () => {
    const host = createFakeHost({ product: "motion" });
    const seen: unknown[] = [];
    const off = host.bridge.subscribe("session@1", "accountChanged", (p) => seen.push(p));
    await expect(host.bridge.invoke("session@1", "getAccount")).resolves.toEqual({
      ok: true,
      data: host.state.account,
    });
    host.emit("session@1", "accountChanged", { state: "signed-out" });
    off();
    expect(seen).toEqual([{ state: "signed-out" }]);
  });

  it("keeps a pending intent across sign-in: save, read, clear", async () => {
    const host = createFakeHost({ product: "motion" });
    const intent = {
      action: "export",
      returnTo: "/editor/p_1",
      idempotencyKey: "k1",
      data: { format: "mp4" },
    };
    const read = () => host.bridge.invoke("session@1", "readPendingIntent");
    await expect(read()).resolves.toEqual({ ok: true, data: { intent: null } });
    await expect(host.bridge.invoke("session@1", "savePendingIntent", { intent })).resolves.toEqual(
      { ok: true, data: null },
    );
    await expect(read()).resolves.toEqual({ ok: true, data: { intent } });
    await expect(host.bridge.invoke("session@1", "clearPendingIntent")).resolves.toEqual({
      ok: true,
      data: null,
    });
    await expect(read()).resolves.toEqual({ ok: true, data: { intent: null } });
    await expect(
      host.bridge.invoke("session@1", "savePendingIntent", { intent: { returnTo: "/x" } }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
  });

  it("handles 401 and 503 from the product's service and leaves other statuses alone", async () => {
    const host = createFakeHost({ product: "motion" });
    const report = (status: number) =>
      host.bridge.invoke("session@1", "reportAuthFailure", { status, code: "x" });
    await expect(report(401)).resolves.toEqual({
      ok: true,
      data: { handled: true, kind: "auth_required", sessionExpired: true },
    });
    await expect(report(503)).resolves.toEqual({
      ok: true,
      data: { handled: true, kind: "auth_unavailable" },
    });
    await expect(report(500)).resolves.toEqual({ ok: true, data: { handled: false } });
    await expect(report(403)).resolves.toEqual({ ok: true, data: { handled: false } });
  });
});

describe("fake host: billing@1", () => {
  it("returns the summary and the resolution cap, and forwards summaryChanged", async () => {
    const host = createFakeHost({ product: "motion", state: { billing: { available: false } } });
    const seen: unknown[] = [];
    const off = host.bridge.subscribe("billing@1", "summaryChanged", (p) => seen.push(p));
    await expect(host.bridge.invoke("billing@1", "getSummary")).resolves.toEqual({
      ok: true,
      data: { available: false },
    });
    await expect(
      host.bridge.invoke("billing@1", "getResolutionCap", { modelId: "image-1" }),
    ).resolves.toEqual({ ok: true, data: { cap: null } });
    host.emit("billing@1", "summaryChanged", { available: true, plan: "pro" });
    off();
    expect(seen).toEqual([{ available: true, plan: "pro" }]);
  });

  it("records the upgrade and checkout flows the product opens", async () => {
    const host = createFakeHost({ product: "motion" });
    const upgrade = { mode: "upgrade", hookId: "studio_free_gate", returnTo: "/editor/p_1" };
    const checkout = { url: "https://open-design.ai/pricing", hookId: "studio_free_gate" };
    await expect(host.bridge.invoke("billing@1", "openUpgrade", upgrade)).resolves.toEqual({
      ok: true,
      data: { opened: true },
    });
    await expect(host.bridge.invoke("billing@1", "openCheckout", checkout)).resolves.toEqual({
      ok: true,
      data: { opened: true },
    });
    expect(host.state.billingFlows).toEqual([
      { method: "openUpgrade", params: upgrade },
      { method: "openCheckout", params: checkout },
    ]);
  });
});

describe("fake host: projects@1", () => {
  it("tracks the active project and announces each change", async () => {
    const host = createFakeHost({ product: "motion" });
    const seen: unknown[] = [];
    const off = host.bridge.subscribe("projects@1", "activeChanged", (p) => seen.push(p));
    const getActive = () => host.bridge.invoke("projects@1", "getActive");
    const project = { id: "p_1", title: "Launch film", href: "/editor/p_1" };
    await expect(getActive()).resolves.toEqual({ ok: true, data: { project: null } });
    await expect(host.bridge.invoke("projects@1", "setActive", { project })).resolves.toEqual({
      ok: true,
      data: null,
    });
    await expect(getActive()).resolves.toEqual({ ok: true, data: { project } });
    await host.bridge.invoke("projects@1", "setActive", { project: null });
    await expect(getActive()).resolves.toEqual({ ok: true, data: { project: null } });
    await expect(
      host.bridge.invoke("projects@1", "setActive", { project: { title: "no id" } }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    off();
    expect(seen).toEqual([{ project }, { project: null }]);
    expect(host.state.activeProject).toBeNull();
  });
});

describe("fake host: projects@1 href", () => {
  it.each([
    "javascript:alert(1)",
    "//evil.example/p_1",
    "https://evil.example",
    "/\\evil.example",
    "editor/p_1",
    "",
  ])("refuses href %j with INVALID_PARAMS and keeps the active project", async (href) => {
    const host = createFakeHost({ product: "motion" });
    const seen: unknown[] = [];
    host.bridge.subscribe("projects@1", "activeChanged", (p) => seen.push(p));
    await expect(
      host.bridge.invoke("projects@1", "setActive", { project: { id: "p_1", href } }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    expect(host.state.activeProject).toBeNull();
    expect(seen).toEqual([]);
  });

  it("accepts an in-app href and a project without one", async () => {
    const host = createFakeHost({ product: "motion" });
    for (const project of [{ id: "p_1", href: "/motion/editor/p_1?tab=a" }, { id: "p_2" }]) {
      await expect(host.bridge.invoke("projects@1", "setActive", { project })).resolves.toEqual({
        ok: true,
        data: null,
      });
      expect(host.state.activeProject).toEqual(project);
    }
  });
});

describe("fake host: chrome@1", () => {
  it("goes back, opens settings and starts sign-in, recording each call", async () => {
    const host = createFakeHost({ product: "motion" });
    await expect(host.bridge.invoke("chrome@1", "back", { fallback: "/explore" })).resolves.toEqual(
      { ok: true, data: null },
    );
    await host.bridge.invoke("chrome@1", "back");
    await host.bridge.invoke("chrome@1", "openSettings", { section: "models", source: "picker" });
    await expect(
      host.bridge.invoke("chrome@1", "requestSignIn", { mode: "guest", returnTo: "/motion" }),
    ).resolves.toEqual({ ok: true, data: { started: true } });
    expect(host.state.chrome).toEqual([
      { method: "back", params: { fallback: "/explore" } },
      { method: "back", params: {} },
      { method: "openSettings", params: { section: "models", source: "picker" } },
      { method: "requestSignIn", params: { mode: "guest", returnTo: "/motion" } },
    ]);
  });

  it("sets and clears the leave guard, and the shell asks before leaving", async () => {
    const host = createFakeHost({ product: "motion" });
    const reasons: unknown[] = [];
    const off = host.bridge.subscribe("chrome@1", "leaveRequested", (p) => reasons.push(p));
    const guard = { message: "Unsaved changes" };
    await expect(host.bridge.invoke("chrome@1", "setLeaveGuard", { guard })).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(host.state.leaveGuard).toEqual(guard);
    host.emit("chrome@1", "leaveRequested", { reason: "navigate" });
    await host.bridge.invoke("chrome@1", "setLeaveGuard", { guard: null });
    expect(host.state.leaveGuard).toBeNull();
    await expect(
      host.bridge.invoke("chrome@1", "setLeaveGuard", { guard: { text: "x" } }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    off();
    expect(reasons).toEqual([{ reason: "navigate" }]);
  });
});

describe("fake host: i18n@1 and models@1", () => {
  it("reads the locale and the locales the shell offers", async () => {
    const host = createFakeHost({ product: "motion", state: { locale: "zh-CN" } });
    await expect(host.bridge.invoke("i18n@1", "getLocale")).resolves.toEqual({
      ok: true,
      data: { locale: "zh-CN" },
    });
    await expect(host.bridge.invoke("i18n@1", "listLocales")).resolves.toEqual({
      ok: true,
      data: { locales: host.state.locales },
    });
  });

  it("lists models by kind and forwards catalogChanged", async () => {
    const host = createFakeHost({ product: "motion" });
    const seen: unknown[] = [];
    const off = host.bridge.subscribe("models@1", "catalogChanged", (p) => seen.push(p));
    await expect(
      host.bridge.invoke("models@1", "listModels", { kind: "video" }),
    ).resolves.toMatchObject({ ok: true, data: { status: "ready", models: [] } });
    await expect(
      host.bridge.invoke("models@1", "listModels", { kind: "image" }),
    ).resolves.toMatchObject({ ok: true, data: { models: [{ id: "opendesign:image-1" }] } });
    expect(host.emit("models@1", "catalogChanged", null)).toBe(1);
    off();
    expect(host.emit("models@1", "catalogChanged", null)).toBe(0);
    expect(seen).toEqual([null]);
  });
});

describe("fake host: events@1", () => {
  it("publishes only under the product's namespace", async () => {
    const host = createFakeHost({ product: "motion" });
    const seen: unknown[] = [];
    const off = host.bridge.subscribe("events@1", "motion:agents-changed", (p) => seen.push(p));
    await expect(
      host.bridge.invoke("events@1", "publish", {
        topic: "motion:agents-changed",
        payload: { n: 1 },
      }),
    ).resolves.toEqual({ ok: true, data: { delivered: 1 } });
    await expect(
      host.bridge.invoke("events@1", "publish", { topic: "game:agents-changed" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "POLICY_DENIED" } });
    await expect(
      host.bridge.invoke("events@1", "publish", { topic: "no-namespace" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_PARAMS" } });
    off();
    expect(seen).toEqual([{ n: 1 }]);
    expect(host.state.published).toEqual([{ topic: "motion:agents-changed", payload: { n: 1 } }]);
  });

  it("lets products subscribe to other namespaces", () => {
    const host = createFakeHost({ product: "motion" });
    const seen: unknown[] = [];
    host.bridge.subscribe("events@1", "shell:theme-changed", (p) => seen.push(p));
    host.emit("events@1", "shell:theme-changed", "dark");
    expect(seen).toEqual(["dark"]);
  });
});

describe("fake host: other capabilities", () => {
  it("switches locale and notifies subscribers", async () => {
    const host = createFakeHost({ product: "motion" });
    const seen: unknown[] = [];
    host.bridge.subscribe("i18n@1", "localeChanged", (p) => seen.push(p));
    await host.bridge.invoke("i18n@1", "setLocale", { locale: "zh-CN" });
    await expect(
      host.bridge.invoke("i18n@1", "setLocale", { locale: "xx" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "INVALID_PARAMS" },
    });
    expect(seen).toEqual([{ locale: "zh-CN" }]);
    expect(host.context().locale).toBe("zh-CN");
  });

  it("records chrome calls without touching the document", async () => {
    const host = createFakeHost({ product: "motion" });
    await host.bridge.invoke("chrome@1", "navigate", { to: "/explore" });
    await host.bridge.invoke("chrome@1", "setTitle", { title: "Editor" });
    await expect(
      host.bridge.invoke("chrome@1", "navigate", { to: "explore" }),
    ).resolves.toMatchObject({
      ok: false,
    });
    expect(host.state.chrome).toEqual([{ method: "navigate", params: { to: "/explore" } }]);
    expect(host.state.title).toBe("Editor");
  });

  it("rejects paths that leave the app wherever a product passes one", async () => {
    const host = createFakeHost({ product: "motion" });
    const outside = ["//evil.example/x", "/\\evil.example", "https://evil.example/x"];
    const accepted: string[] = [];
    for (const path of outside) {
      for (const [capability, method, params] of [
        ["chrome@1", "navigate", { to: path }],
        ["chrome@1", "back", { fallback: path }],
        ["chrome@1", "requestSignIn", { returnTo: path }],
        ["chrome@1", "requestSignIn", { intent: { action: "export", returnTo: path } }],
        ["session@1", "savePendingIntent", { intent: { action: "export", returnTo: path } }],
        ["session@1", "reportAuthFailure", { status: 401, returnTo: path }],
        ["billing@1", "openUpgrade", { mode: "upgrade", hookId: "gate", returnTo: path }],
      ] as const) {
        const result = await host.bridge.invoke(capability, method, params);
        if (result.ok || result.error.code !== "INVALID_PARAMS") {
          accepted.push(`${capability} ${method} ${path}`);
        }
      }
    }
    expect(accepted).toEqual([]);
    expect(host.state.chrome).toEqual([]);
    expect(host.state.pendingIntent).toBeNull();
    expect(host.state.billingFlows).toEqual([]);
  });

  it("opens checkout only for https: URLs and in-app paths", async () => {
    const host = createFakeHost({ product: "motion" });
    const codes: Record<string, string> = {};
    for (const url of ["javascript:alert(1)", "http://pay.example", "//pay.example", "data:,x"]) {
      const result = await host.bridge.invoke("billing@1", "openCheckout", { url });
      codes[url] = result.ok ? "ok" : result.error.code;
    }
    expect(Object.values(codes)).toEqual(Array(4).fill("POLICY_DENIED"));
    for (const url of [undefined, "/pricing", "https://open-design.ai/pricing"]) {
      await expect(host.bridge.invoke("billing@1", "openCheckout", { url })).resolves.toEqual({
        ok: true,
        data: { opened: true },
      });
    }
  });

  it("offers only the chosen capabilities, with overrides and statuses", async () => {
    const host = createFakeHost({
      product: "motion",
      capabilities: ["session@1", "billing@1", "models@1"],
      status: { "models@1": "degraded" },
      handlers: { "billing@1": { getSummary: () => hostOk({ available: false }) } },
    });
    await expect(host.bridge.invoke("billing@1", "getSummary")).resolves.toEqual({
      ok: true,
      data: { available: false },
    });
    await expect(host.bridge.invoke("storage@1", "get", { key: "x" })).resolves.toMatchObject({
      ok: false,
      error: { code: "UNSUPPORTED" },
    });
    const result = negotiate(
      {
        specVersion: "1",
        name: "motion",
        version: "1.0.0",
        od: { kind: "product", capabilities: ["session@1"], optionalCapabilities: ["models@1"] },
      },
      host.offer(),
    );
    expect(result).toMatchObject({ load: true, degraded: ["models@1"] });
    expect(host.usedCapabilities()).toEqual(["billing@1", "storage@1"]);
  });

  it("supports capabilities the catalog does not define through handlers", async () => {
    const host = createFakeHost({
      product: "motion",
      capabilities: ["atom.exec@1"],
      handlers: { "atom.exec@1": { run: () => hostOk({ exitCode: 0 }) } },
    });
    await expect(host.bridge.invoke("atom.exec@1", "run")).resolves.toEqual({
      ok: true,
      data: { exitCode: 0 },
    });
  });
});

describe("fake host: mount context", () => {
  it("presents the product as the web app with no feature switches by default", () => {
    const { basePath, env } = createFakeHost({ product: "motion" }).context();
    expect(basePath).toBe("/motion");
    expect(env).toEqual({ mode: "web", features: {} });
  });

  it("takes the runtime mode and the backend's feature switches from the options", () => {
    const host = createFakeHost({
      product: "motion",
      env: { mode: "embedded", features: { diskless: true } },
    });
    expect(host.context().env).toEqual({ mode: "embedded", features: { diskless: true } });
    expect(createFakeHost({ product: "motion", env: { mode: "desktop" } }).context().env).toEqual({
      mode: "desktop",
      features: {},
    });
  });
});
