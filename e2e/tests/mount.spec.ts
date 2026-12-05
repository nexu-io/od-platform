import { expect, test } from "@playwright/test";
import { consoleLog, liveMounts, productRoot, shellNav } from "./helpers.ts";

test("a deep link mounts the product at its sub-path, with its features and context", async ({
  page,
}) => {
  await page.goto("/alpha/explore/nebula?tab=a#details");
  await expect(page.getByRole("heading", { name: "Alpha item nebula" })).toBeVisible();
  expect(page.url()).toMatch(/\/alpha\/explore\/nebula\?tab=a#details$/);
  await expect(productRoot(page)).toHaveCount(1);
  await expect(productRoot(page, "alpha").getByTestId("alpha-layout")).toBeVisible();
  await expect(page).toHaveTitle("Alpha · nebula");
  // `features` from the registry entry arrive as `env.features`.
  await expect(page.getByTestId("alpha-banner")).toBeVisible();
  expect((await liveMounts(page)).alpha).toBe(1);

  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByTestId("alpha-context")).toHaveText(
    /basePath \/alpha · mode web · locale en · i18n@1 en/,
  );
});

test("the navigation shows label_i18n and title_i18n for the shell's locale", async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: "zh-HK" });
  const page = await context.newPage();
  await page.goto("/alpha");
  const nav = shellNav(page);
  await expect(nav.getByText("阿尔法", { exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "阿尔法首页" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "探索" })).toBeVisible();
  // No zh-CN label: the source text.
  await expect(nav.getByRole("link", { name: "Editor" })).toBeVisible();
  await expect(page.getByTestId("alpha-context")).toContainText("locale zh-CN");
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
  await context.close();
});

test("products that cannot load show a notice in their route; the others keep working", async ({
  page,
}) => {
  const log = consoleLog(page);
  // Refused by negotiation: gamma requires models@1, which the shell does not offer.
  await page.goto("/gamma");
  await expect(page.getByTestId("product-notice")).toHaveAttribute("data-od-notice", "refused");
  await expect(page.getByTestId("product-notice")).toContainText("does not offer models@1");
  await expect(productRoot(page)).toHaveCount(0);

  // mount() fails: delta's notice, and nothing delta rendered stays in the document.
  await shellNav(page).getByRole("link", { name: "Delta home" }).click();
  await expect(page.getByTestId("product-notice")).toHaveAttribute("data-od-notice", "mount");
  await expect(page.getByTestId("product-notice")).toContainText("delta failed on purpose");
  await expect(productRoot(page, "delta")).toHaveCount(0);
  await expect(page.getByText("delta is starting")).toHaveCount(0);

  // Enabled in the registry but not part of this build.
  await page.goto("/motion/explore");
  await expect(page.getByTestId("product-notice")).toHaveAttribute("data-od-notice", "unavailable");

  // Alpha still mounts.
  await page.goto("/delta");
  await expect(page.getByTestId("product-notice")).toHaveAttribute("data-od-notice", "mount");
  await shellNav(page).getByRole("link", { name: "Alpha home" }).click();
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  expect(await liveMounts(page)).toMatchObject({ alpha: 1, delta: 0 });
  expect(log.filter((line) => line.includes("gamma should not"))).toEqual([]);
});

test("a product built into the shell without a service URL has no route and no navigation", async ({
  page,
}) => {
  // `hidden` is in e2e/composition.json, so its code and manifest are in this build, but its
  // registry entry has no service URL (B5: removing the service URL removes the product).
  const log = consoleLog(page);
  await page.goto("/hidden");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await expect(productRoot(page)).toHaveCount(0);
  await expect(shellNav(page).getByText("Alpha home")).toBeVisible();
  await expect(shellNav(page).getByText(/hidden/i)).toHaveCount(0);
  expect(log.filter((line) => line.startsWith("[hidden]"))).toEqual([]);
});

test("a product can switch the shell locale without remounting", async ({ page }) => {
  await page.goto("/alpha?localeSwitch");
  const context = page.getByTestId("alpha-context");
  await expect(context).toHaveText(/locale en · i18n@1 en$/);
  await page.getByRole("button", { name: "Switch to Simplified Chinese" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(context).toHaveText(/locale en · i18n@1 zh-CN$/);
  await expect(shellNav(page)).toHaveAttribute("aria-label", "产品");
  await expect(shellNav(page).getByRole("link", { name: "探索" })).toBeVisible();
  expect((await liveMounts(page)).alpha).toBe(1);

  await page.reload();
  await expect(context).toHaveText(/locale zh-CN · i18n@1 zh-CN$/);
});
