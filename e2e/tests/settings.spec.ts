import { readView, viewAttributes } from "../view-probe.ts";
import { storageKey } from "@opendesignai/contracts";
import { expect } from "@playwright/test";
import { button, test, visit } from "./billing-fixture.ts";
import { shellEvents } from "./helpers.ts";

test.use({ locale: "en-US" });

for (const [section, endpoint, content] of [
  ["account", "account/summary", "Alice"],
  ["subscription", "account/summary", "Current plan"],
  ["models", "models/catalog", "Image A"],
] as const) {
  test(`shows a skeleton while Settings ${section} loads`, async ({
    page,
    upstream: _upstream,
  }, info) => {
    const response = Promise.withResolvers<void>();
    await page.route(`**/${endpoint}*`, async (route) => {
      await response.promise;
      await route.continue();
    });
    const main = page.getByRole("main");
    const loading = main.getByRole("status", { name: "Loading…", exact: true });
    try {
      await page.goto(`/settings/${section}`, { waitUntil: "commit" });
      await expect(loading).toBeVisible();
      await expect(loading.locator("span")).toHaveCount(3);
      await expect(loading).toHaveText("");
      if (info.project.name === "dev") expect(await viewAttributes(page)).toEqual({});
    } finally {
      response.resolve();
    }
    await expect(main.getByText(content, { exact: true })).toBeVisible();
    await expect(loading).toHaveCount(0);
    if (info.project.name === "dev") {
      await expect
        .poll(() => readView(page))
        .toEqual({
          product: "shell",
          route: "settings",
          params: { section },
        });
    }
  });
}

test("opens model and appearance sections from the product bridge", async ({ page, upstream }) => {
  await visit(page);
  await button(page, "Open models settings").click();
  await expect(page).toHaveURL(/\/settings\/models$/);
  await expect(page.getByRole("heading", { name: "Models", exact: true })).toBeVisible();
  await expect(page.getByText("Image A", { exact: true })).toBeVisible();
  expect(upstream.modelsCalls).toContain("");

  await page.goBack();
  await button(page, "Open appearance settings").click();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await page.getByLabel("Theme", { exact: true }).selectOption("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByLabel("Language", { exact: true }).selectOption("zh-CN");
  await expect(page.getByRole("heading", { name: "外观" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "外观" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("keeps the appearance settings inside a narrow viewport with enlarged text", async ({
  page,
}) => {
  const width = 360;
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/settings/appearance");
  await page.getByLabel("Language", { exact: true }).selectOption("de");
  const theme = page.locator("#od-settings-theme");
  await theme.selectOption("system");
  await expect(theme.locator("option:checked")).toHaveText("Systemeinstellung verwenden");
  await page.addStyleTag({ content: "#od-settings-theme { font-size: 32px; }" });
  await expect(theme).toHaveCSS("font-size", "32px");
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width);
});

test("opens the settings home and records one diagnostic for an unknown section", async ({
  page,
  upstream: _upstream,
}) => {
  await visit(page);
  await button(page, "Open unlisted settings").click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  const events = await shellEvents(page);
  expect(events.filter(({ type }) => type === "unknown-settings-section")).toEqual([
    expect.objectContaining({ product: "alpha" }),
  ]);
  await page.getByRole("link", { name: "MCP", exact: true }).click();
  await expect(
    page.getByRole("main").getByRole("link", { name: "Set up connection" }),
  ).toHaveAttribute("href", "/motion/mcp-setup");
});

test("preserves Help and About settings bookmarks", async ({ page, upstream: _upstream }) => {
  await page.goto("/settings/help?from=bookmark#resources");
  await expect(page.getByRole("heading", { name: "Help", exact: true })).toBeVisible();
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Documentation" })).toHaveAttribute(
    "href",
    "https://github.com/nexu-io/openmotion/tree/main/docs",
  );
  await expect(main.getByRole("link", { name: "Feedback" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Set up connection" })).toHaveAttribute(
    "href",
    "/motion/mcp-setup",
  );

  await page.goto("/?page=settings&section=about&from=bookmark#resources");
  await expect(page).toHaveURL(/\/settings\/about\?from=bookmark#resources$/);
  await expect(main.getByRole("heading", { name: "About OpenDesign" })).toBeVisible();
  await expect(main.getByRole("link", { name: "What's new" })).toBeVisible();
});

test("applies the privacy setting to the tracking provider and the stored consent", async ({
  page,
  context,
  upstream: _upstream,
}) => {
  await visit(page);
  const receipt = page.getByLabel("Tracking receipt");
  await button(page, "Track allowed event").click();
  await expect(receipt).toHaveText("true");

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Privacy & data" }).click();
  const consent = page.getByRole("checkbox", { name: "Share usage data" });
  await expect(consent).toBeChecked();
  await consent.uncheck();
  expect((await context.storageState()).origins[0]?.localStorage).toContainEqual({
    name: storageKey("shell", "tracking-consent"),
    value: "off",
  });
  await page.goBack();
  await page.goBack();
  await button(page, "Track allowed event").click();
  await expect(receipt).toHaveText("false");

  await page.goto("/settings/privacy");
  await expect(consent).not.toBeChecked();
  await consent.check();
  await page.goto("/alpha/explore");
  await button(page, "Track allowed event").click();
  await expect(receipt).toHaveText("true");
});

test("manages workspace tokens and connected applications through the configured service", async ({
  page,
  upstream,
}) => {
  await visit(page);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Account", exact: true }).click();
  const main = page.getByRole("main");
  await expect(main.getByText("Alice", { exact: true })).toBeVisible();
  const tokens = main.getByRole("region", { name: "Personal access tokens" });
  await expect(tokens.getByText("Test runner")).toBeVisible();
  await tokens.getByLabel("Token name").fill("Build runner");
  await tokens.getByRole("button", { name: "Create token" }).click();
  await expect(tokens.getByText("Copy your new token now")).toBeVisible();
  await expect(tokens.locator("code").filter({ hasText: "fake-once-only-value" })).toBeVisible();
  await tokens.getByRole("button", { name: "Dismiss" }).click();
  await expect(tokens.getByText("Copy your new token now")).toHaveCount(0);
  const newToken = tokens.getByRole("listitem").filter({ hasText: "Build runner" });
  await expect(newToken).toBeVisible();
  await newToken.getByRole("button", { name: "Revoke" }).click();
  await newToken.getByRole("button", { name: "Confirm revocation" }).click();
  await expect(newToken).toHaveCount(0);

  const connections = main.getByRole("region", { name: "Connected applications" });
  await expect(connections.getByText("Local editor")).toBeVisible();
  await connections.getByRole("button", { name: "Disconnect" }).click();
  await connections.getByRole("button", { name: "Confirm disconnection" }).click();
  await expect(connections.getByText("No connected applications yet.")).toBeVisible();
  expect(upstream.accessRequests).toEqual(
    expect.arrayContaining([
      { method: "GET", path: "/tokens" },
      { method: "POST", path: "/tokens", body: { name: "Build runner", expiresInDays: 90 } },
      { method: "DELETE", path: "/tokens/new-token" },
      { method: "GET", path: "/connections" },
      { method: "DELETE", path: "/connections/local%2Fclient" },
    ]),
  );

  await page.getByRole("link", { name: "Subscription & usage" }).click();
  await expect(main.getByText("plus", { exact: true })).toBeVisible();
});

test("probe reports each settled Settings section, including legacy aliases", async ({
  page,
  upstream: _upstream,
}, info) => {
  test.skip(info.project.name !== "dev");
  await page.goto("/?page=settings&section=providers");
  await expect
    .poll(() => readView(page))
    .toEqual({
      product: "shell",
      route: "settings",
      params: { section: "models" },
    });
  for (const [section, name] of [
    ["account", "Account"],
    ["subscription", "Subscription & usage"],
    ["appearance", "Appearance"],
    ["privacy", "Privacy & data"],
    ["mcp", "MCP"],
    ["help", "Help"],
    ["about", "About OpenDesign"],
  ] as const) {
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("link", { name, exact: true })
      .click();
    await expect
      .poll(() => readView(page))
      .toEqual({ product: "shell", route: "settings", params: { section } });
  }
  await page.goto("/settings");
  await expect
    .poll(() => readView(page))
    .toEqual({ product: "shell", route: "settings", params: {} });
});
