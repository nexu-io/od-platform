import { expect } from "@playwright/test";
import { button, label, test, visit } from "./billing-fixture.ts";
import { installNativeFixture, nativeCalls, nativeEvent } from "./desktop-native.fixture.ts";

test("negotiates a desktop host, hands off login once and re-reads the cloud account", async ({
  page,
  upstream,
}) => {
  upstream.signedIn = false;
  await installNativeFixture(page, { locale: "en" });
  await visit(page, false);
  await expect(button(page, "Sign in")).toBeEnabled();
  await button(page, "Sign in").click();
  await expect(button(page, "Sign in")).toBeDisabled();
  expect(await nativeCalls(page, "startBrowserLogin")).toEqual([
    {
      capability: "account",
      method: "startBrowserLogin",
      params: { returnPath: "/alpha/explore" },
    },
  ]);
  expect(upstream.login).toHaveLength(0);
  await nativeEvent(page, "account", "state", { status: "canceled" });
  await expect(button(page, "Sign in")).toBeEnabled();

  await button(page, "Sign in").click();
  upstream.signedIn = true;
  await nativeEvent(page, "account", "state", { status: "authenticated", completedAt: "now" });
  await expect(button(page, "Sign out")).toBeVisible();
  expect(upstream.summaryCalls).toContain("?refresh=true");
  expect(upstream.login).toHaveLength(0);
  expect(await nativeCalls(page, "startBrowserLogin")).toHaveLength(2);
  expect(await nativeCalls(page, "rendererReady")).toHaveLength(1);
  expect(await nativeCalls(page, "recordEvent")).toHaveLength(0);
  await expect(page).toHaveURL(/\/alpha\/explore$/u);
});

test("opens Pricing through native external browser and refreshes billing once on focus", async ({
  page,
  context,
  upstream,
}) => {
  await installNativeFixture(page, { locale: "en" });
  await visit(page);
  await button(page, "Read summary").click();
  await expect(label(page, "Billing summary")).toContainText('"plan":"plus"');
  await button(page, "Open campaign checkout").click();
  await expect(label(page, "Checkout result")).toContainText('"opened":true');
  const [call] = await nativeCalls(page, "openExternal");
  expect(new URL(String(call?.params?.url)).origin).toBe("https://pricing.example.test");
  expect(context.pages()).toHaveLength(1);
  expect(upstream.handoffs).toHaveLength(0);
  const prior = upstream.summaryCalls.filter((query) => query === "?refresh=true").length;
  upstream.plan = "pro";
  await nativeEvent(page, "window", "focus", { focused: false });
  await nativeEvent(page, "window", "focus", { focused: true });
  await nativeEvent(page, "window", "focus", { focused: true });
  await expect(label(page, "Billing summary changed")).toContainText('"plan":"pro"');
  expect(upstream.summaryCalls.filter((query) => query === "?refresh=true")).toHaveLength(
    prior + 1,
  );
});

test("does not open a popup or save checkout when native external open is denied", async ({
  page,
  context,
  upstream,
}) => {
  await installNativeFixture(page, { locale: "en", refuseExternal: true });
  await visit(page);
  await button(page, "Open campaign checkout").click();
  await expect(label(page, "Checkout result")).toContainText('"opened":false');
  expect(await nativeCalls(page, "openExternal")).toHaveLength(1);
  expect(context.pages()).toHaveLength(1);
  expect(upstream.handoffs).toHaveLength(0);
});

test("native locale wins at startup and shell and native language changes stay synchronized", async ({
  page,
}) => {
  await installNativeFixture(page, { locale: "fr" });
  await page.goto("/alpha?localeSwitch");
  const context = page.getByTestId("alpha-context");
  await expect(context).toContainText("mode desktop · locale fr · i18n@1 fr");
  expect(await nativeCalls(page, "set")).toHaveLength(0);
  await button(page, "Switch to Simplified Chinese").click();
  await expect(context).toContainText("i18n@1 zh-CN");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect
    .poll(() => nativeCalls(page, "set"))
    .toEqual([
      { capability: "preferences", method: "set", params: { key: "locale", value: "zh-CN" } },
    ]);
  await nativeEvent(page, "preferences", "changed", { values: { locale: "en" } });
  await expect(context).toContainText("i18n@1 en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(await nativeCalls(page, "set")).toHaveLength(1);
});

test("incompatible native version leaves product and auth in web mode", async ({ page }) => {
  await installNativeFixture(page, { version: "2.0.0", locale: "fr" });
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-context")).toContainText("mode web");
  expect(await nativeCalls(page, "getAll")).toHaveLength(0);
  expect(await nativeCalls(page, "rendererReady")).toHaveLength(0);
});

test("native host reload gets a beforeunload veto for a dirty product; staying retains the draft", async ({
  page,
}) => {
  await installNativeFixture(page, { locale: "en" });
  await page.goto("/alpha/editor");
  await page.getByLabel("Save when the shell asks to leave").uncheck();
  await page.getByLabel("Draft").fill("unsaved words");
  await expect(page.getByTestId("alpha-dirty")).toHaveText("unsaved · guarded");
  const dialog = page.waitForEvent("dialog").then(async (prompt) => {
    const type = prompt.type();
    await prompt.dismiss();
    return type;
  });
  await page.evaluate(() => {
    location.reload();
  });
  expect(await dialog).toBe("beforeunload");
  await expect(page.getByLabel("Draft")).toHaveValue("unsaved words");
  await expect(page).toHaveURL(/\/alpha\/editor$/u);
  expect(await nativeCalls(page, "rendererReady")).toHaveLength(1);
});

test("native Settings menu uses the platform route and usage consent updates native telemetry", async ({
  page,
}) => {
  await installNativeFixture(page, { locale: "en" });
  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-context")).toContainText("mode desktop");
  await nativeEvent(page, "window", "menuAction", "open-settings");
  await expect(page).toHaveURL(/\/settings(?:\/account)?$/u);
  await page.getByRole("link", { name: "Privacy & data" }).click();
  await page.getByRole("checkbox", { name: "Share usage data" }).uncheck();
  await expect
    .poll(() => nativeCalls(page, "setEnabled"))
    .toEqual([{ capability: "telemetry", method: "setEnabled", params: { enabled: false } }]);
  expect(await nativeCalls(page, "recordEvent")).toHaveLength(0);
});
