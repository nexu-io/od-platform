import { describe, expect, it } from "vitest";
import { hostOk } from "../bridge.ts";
import { STORAGE_KEY_PREFIX, storageKey } from "../capabilities/storage.ts";
import type { ProductManifest } from "../manifest.ts";
import { negotiate } from "../negotiate.ts";
import { productBinding } from "../product-binding.ts";
import { createFakeHost } from "./fake-host.ts";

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
    name: "motion",
    version: "0.1.0",
    od: { kind: "product", capabilities: ["tracking@1"], tracking: { product: "openmotion" } },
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
      { event: "editor_opened", product: "openmotion" },
      { event: "export_done", properties: { format: "mp4" }, product: "openmotion" },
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
