// @vitest-environment node
// The SDK and its React entry as a product installs them: packed tarballs, with the product's
// own React as the peer. Server rendering keeps this to Node; hooks fail if the entry gets a
// React copy of its own.
import { createHostBridge, hostOk, negotiateLocale, SPEC_VERSION } from "@opendesignai/contracts";
import { createFakeHost, requestFakeLeave } from "@opendesignai/contracts/testing";
import {
  confirmLeave,
  connectShell,
  shellFetch,
  subscribeReleaseMismatch,
  withInvokeOptions,
} from "@opendesignai/shell-sdk";
import {
  ShellProvider,
  createI18n,
  createTracker,
  useLeaveGuard,
} from "@opendesignai/shell-sdk/react";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const messages = { "zh-CN": { Hello: "你好" } };
const { I18nProvider, useI18n } = createI18n({
  languages: [
    { locale: "en", label: "English" },
    { locale: "zh-CN", label: "简体中文" },
  ],
  translate: (locale, message) => messages[locale]?.[message] ?? message,
});

function Greeting() {
  const { locale, t } = useI18n();
  useLeaveGuard("Unsaved changes", { onLeave() {} });
  return h("p", null, `${locale}: ${t("Hello")}`);
}

describe("acme against the published shell SDK", () => {
  it("calls capabilities through the bridge", async () => {
    const host = createFakeHost({ product: "acme" });
    const sdk = await connectShell(host.bridge);
    expect(sdk.available("storage@1")).toBe(true);
    await expect(sdk.storage.set({ key: "drafts", value: "[]" })).resolves.toMatchObject({
      ok: true,
    });
    expect([...host.state.storage.local.keys()]).toEqual(["od.acme.v1.drafts"]);
  });

  it("renders the React adapters with the product's React, inside a shell and without one", () => {
    const locale = negotiateLocale("zh-Hans", ["en", "zh-CN"]) ?? "en";
    const host = createFakeHost({ product: "acme", state: { locale } });
    const inShell = h(
      ShellProvider,
      { context: host.context() },
      h(I18nProvider, null, h(Greeting)),
    );
    expect(renderToString(inShell)).toBe("<p>zh-CN: 你好</p>");
    const standalone = h(I18nProvider, { initialLocale: "en" }, h(Greeting));
    expect(renderToString(standalone)).toBe("<p>en: Hello</p>");
  });

  it("confirms a fake leave request through the core entry", async () => {
    const host = createFakeHost({ product: "acme" });
    const sdk = await connectShell(host.bridge);
    const guard = { guard: { message: "Unsaved changes" } };
    await expect(
      withInvokeOptions(sdk, { timeoutMs: 0 }).chrome.setLeaveGuard(guard),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "TIMEOUT" },
    });
    await expect(sdk.chrome.setLeaveGuard(guard)).resolves.toEqual({ ok: true, data: null });
    let confirmation;
    const off = sdk.chrome.on("leaveRequested", ({ requestId }) => {
      confirmation = confirmLeave(sdk, requestId);
    });
    try {
      await expect(requestFakeLeave(host, "navigate", 100)).resolves.toBe(true);
      await expect(confirmation).resolves.toEqual({ ok: true, data: null });
    } finally {
      off();
    }
  });

  it("reads a legacy storage key through the packed contract and SDK", async () => {
    const host = createFakeHost({
      product: "acme",
      legacyKeys: [{ key: "drafts", legacy: "acme-drafts" }],
    });
    host.state.storage.local.set("acme-drafts", "[]");
    const sdk = await connectShell(host.bridge);
    await expect(sdk.storage.get({ key: "drafts" })).resolves.toEqual({
      ok: true,
      data: { value: "[]" },
    });
    expect(host.state.storage.local.get("od.acme.v1.drafts")).toBe("[]");
  });

  it("queries and observes optional campaign placements through the packed SDK", async () => {
    const serverTime = "2026-12-05T09:00:00Z";
    const host = createHostBridge({
      info: { product: "acme", hostKind: "test", shellVersion: "1", specVersion: SPEC_VERSION },
      providers: [
        {
          id: "campaigns@1",
          methods: { list: () => hostOk({ serverTime, placements: [] }) },
          events: ["changed"],
        },
      ],
    });
    const sdk = await connectShell(host.bridge);
    const received = [];
    const off = sdk.campaigns.on("changed", (event) => received.push(event));
    try {
      await expect(sdk.campaigns.list()).resolves.toEqual(hostOk({ serverTime, placements: [] }));
      host.emit("campaigns@1", "changed", null);
      expect(received).toEqual([null]);
    } finally {
      off();
    }
  });

  it("uses the packed release-aware fetch and mismatch observer", async () => {
    const sdk = await connectShell(createFakeHost({ product: "acme" }).bridge);
    const digest = `sha256:${"a".repeat(64)}`;
    const response = new Response(null, {
      headers: { "x-od-release": `sha256:${"b".repeat(64)}` },
    });
    const send = vi.fn(async () => response);
    const changed = vi.fn();
    const off = subscribeReleaseMismatch(changed);
    try {
      vi.stubGlobal("document", {
        baseURI: "https://example.test/",
        querySelector: () => ({ content: digest }),
      });
      vi.stubGlobal("window", { location: { origin: "https://example.test" } });
      vi.stubGlobal("fetch", send);
      expect(sdk.fetch).toBe(shellFetch);
      await expect(sdk.fetch("/acme")).resolves.toBe(response);
      expect(send.mock.calls[0][1].headers.get("x-od-release")).toBe(digest);
      expect(changed).toHaveBeenCalledOnce();
    } finally {
      off();
      vi.unstubAllGlobals();
    }
  });

  it("reports views only to a host that offers the probe", async () => {
    const report = { href: "/acme", view: { route: "home", params: {} } };
    const reportView = vi.fn(() => hostOk(null));
    const host = createHostBridge({
      info: { product: "acme", hostKind: "test", shellVersion: "1", specVersion: SPEC_VERSION },
      providers: [{ id: "viewProbe@1", methods: { reportView } }],
    });
    const ordinary = await connectShell(createFakeHost({ product: "acme" }).bridge);
    expect(ordinary.reportView).toBeUndefined();
    const sdk = await connectShell(host.bridge);
    await expect(sdk.reportView(report)).resolves.toEqual(hostOk(null));
    expect(reportView.mock.calls[0][0]).toEqual(report);
  });

  it("tracks through the bridge once connected", async () => {
    const host = createFakeHost({ product: "acme" });
    const tracker = createTracker();
    await expect(tracker.track("opened", { from: "nav" })).resolves.toBe("config_unavailable");
    const disconnect = tracker.connect(host.context());
    await expect(tracker.track("opened", { from: "nav" })).resolves.toBe("queued");
    disconnect();
    expect(host.state.tracked).toMatchObject([
      { event: "opened", properties: { from: "nav" }, product: "acme" },
    ]);
  });
});
