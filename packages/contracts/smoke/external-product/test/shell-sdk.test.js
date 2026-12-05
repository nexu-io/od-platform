// @vitest-environment node
// The SDK and its React entry as a product installs them: packed tarballs, with the product's
// own React as the peer. Server rendering keeps this to Node; hooks fail if the entry gets a
// React copy of its own.
import { createFakeHost } from "@opendesignai/contracts/testing";
import { connectShell } from "@opendesignai/shell-sdk";
import { ShellProvider, createI18n, createTracker } from "@opendesignai/shell-sdk/react";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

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
    const host = createFakeHost({ product: "acme", state: { locale: "zh-CN" } });
    const inShell = h(
      ShellProvider,
      { context: host.context() },
      h(I18nProvider, null, h(Greeting)),
    );
    expect(renderToString(inShell)).toBe("<p>zh-CN: 你好</p>");
    const standalone = h(I18nProvider, { initialLocale: "en" }, h(Greeting));
    expect(renderToString(standalone)).toBe("<p>en: Hello</p>");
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
