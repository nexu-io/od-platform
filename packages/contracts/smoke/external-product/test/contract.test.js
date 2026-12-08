import {
  assertContract,
  checkHost,
  checkProduct,
  createFakeHost,
} from "@opendesignai/contracts/testing";
import {
  isProductLoadingEntry,
  negotiate,
  storageKey,
  validateManifest,
} from "@opendesignai/contracts";
import schema from "@opendesignai/contracts/schema/product-manifest.v1.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import manifest from "../open-design.json" with { type: "json" };

describe("acme against the published contract", () => {
  it("honours the contract", async () => {
    const report = await checkProduct({
      manifest,
      load: () => import("../src/mount.js"),
      exercise: async ({ element, host }) => {
        element.querySelector("button")?.click();
        await host.bridge.invoke("i18n@1", "setLocale", { locale: "zh-CN" });
        expect(element.querySelector("h1")?.textContent).toBe("你好，Acme");
        expect(host.state.chrome).toEqual([{ method: "navigate", params: { to: "/explore" } }]);
        // The fake shell adds the manifest's od.tracking.product to the mount's event.
        expect(host.state.tracked.map((event) => event.product)).toEqual(["acme-web"]);
        // One mount point per product, at /<name>.
        expect(element.dataset.basePath).toBe("/acme");
      },
    });
    assertContract(report);
    // An entry point this contract does not know (od.app.panels) is ignored; the rest loads.
    expect(report.negotiation?.ignoredFields).toEqual(["od.app.panels"]);
  });

  it.each([
    [{}, "web"],
    [{ mode: "desktop" }, "desktop"],
    [{ mode: "embedded", features: { diskless: true } }, "embedded"],
    // A newer shell may send a mode this product does not know yet: it is treated as web.
    [{ mode: "kiosk" }, "web"],
  ])("renders for the runtime environment %o as %s", async (env, expected) => {
    let mode;
    const report = await checkProduct({
      manifest,
      load: () => import("../src/mount.js"),
      host: { env },
      exercise: ({ element }) => {
        mode = element.dataset.mode;
      },
    });
    assertContract(report);
    expect(mode).toBe(expected);
  });

  it("is not loaded when the shell does not know its mount entry version", () => {
    const next = {
      ...manifest,
      od: { ...manifest.od, app: { mount: { expose: "./A", version: "2" } } },
    };
    const offer = { specVersion: "1", capabilities: [] };
    expect(negotiate(next, offer)).toMatchObject({
      load: false,
      outcome: "unsupported-mount-version",
      unsupportedMountVersion: "2",
    });
  });

  it("still mounts when the shell lacks the optional models@1", async () => {
    const report = await checkProduct({
      manifest,
      load: () => import("../src/mount.js"),
      host: { capabilities: ["storage@1", "chrome@1", "i18n@1", "tracking@1"] },
    });
    assertContract(report);
    expect(report.negotiation?.missingOptional).toEqual(["models@1"]);
  });

  it("writes storage under od.acme.v<schemaVersion>.", async () => {
    const host = createFakeHost({ product: "acme" });
    await host.bridge.invoke("storage@1", "set", { key: "draft", value: "{}" });
    expect([...host.state.storage.local.keys()]).toEqual(["od.acme.v1.draft"]);
    expect(storageKey("acme", "draft", 2)).toBe("od.acme.v2.draft");
  });

  it("checks a host from the packed testing entry", async () => {
    const host = createFakeHost({
      product: "acme",
      legacyKeys: [{ key: "draft", legacy: "old-draft" }],
    });
    const store = host.state.storage.local;
    const report = await checkHost(host.bridge, {
      storage: {
        key: "draft",
        legacyKey: "old-draft",
        read: (key) => store.get(key) ?? null,
        seed: (key, value) => store.set(key, value),
      },
    });
    expect(report.ok).toBe(true);
    expect(report.checks.every(({ status }) => status === "pass")).toBe(true);
  });

  it("catches a product that breaks the contract", async () => {
    const report = await checkProduct({
      manifest: { ...manifest, name: "leaky" },
      load: () => import("../src/leaky-mount.js"),
    });
    const failed = report.checks
      .filter((check) => check.status === "fail" && check.severity === "error")
      .map((check) => check.id);
    expect(report.ok).toBe(false);
    expect(failed).toEqual([
      "unmount.empties-root",
      "unmount.no-leftover-nodes",
      "unmount.releases-subscriptions",
      "globals.styles",
      "globals.title",
      "globals.lang",
      "capabilities.declared",
    ]);
  });

  it("accepts optional loading and preload entries from a packed contract", () => {
    const loading = { version: "1", html: "<p>Loading</p>", css: "", providesHeader: true };
    const app = { ...manifest.od.app, loading, preload: ["./AcmeStudio"] };
    expect(isProductLoadingEntry(loading)).toBe(true);
    expect(validateManifest({ ...manifest, od: { ...manifest.od, app } })).toEqual([]);
  });

  it("ships the manifest JSON Schema and the negotiation rules", () => {
    expect(schema.$id).toBe("https://open-design.ai/schemas/product.v1.json");
    const offer = { specVersion: "1", capabilities: [] };
    expect(negotiate({ ...manifest, specVersion: "2" }, offer).outcome).toBe(
      "unsupported-spec-version",
    );
  });
});
