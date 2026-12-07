import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "@playwright/test";
import {
  expectNotReloaded,
  liveMounts,
  markPage,
  productRoot,
  shellEvents,
  shellNav,
} from "./helpers.ts";

for (const width of [1440, 2000]) {
  test(`uses a single product header at ${width}px and restores the shell header on leave`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/alpha/explore?productHeader");
    const header = page.getByRole("banner", { name: "Alpha header" });
    const settings = header.getByRole("link", { name: "Settings", exact: true });
    await expect(settings).toBeVisible();
    await expect(header.getByRole("link", { name: "OpenDesign" })).toBeVisible();
    await expect(
      header.getByRole("navigation", { name: "Alpha creative navigation" }),
    ).toBeVisible();
    await expect(page.getByRole("banner")).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
    await expect(header.getByRole("combobox", { name: "Switch product" })).toHaveValue("/alpha");
    const heading = page.getByRole("heading", { name: "Alpha explore" });
    await expect(heading).toBeInViewport({ ratio: 1 });
    const main = page.getByRole("main");
    await expect(main).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(main).toBeFocused();
    const headerBounds = await header.boundingBox();
    const headingBounds = await heading.boundingBox();
    expect(headerBounds?.y).toBe(0);
    expect(headingBounds?.y).toBeGreaterThanOrEqual(
      headerBounds ? headerBounds.y + headerBounds.height : Infinity,
    );
    await testInfo.attach(`combined-header-${width}`, {
      body: await header.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await markPage(page);
    await settings.click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(header).toHaveCount(0);
    await expect(page.getByRole("banner").getByRole("link", { name: "OpenDesign" })).toBeVisible();
    await expect
      .poll(async () =>
        (await shellEvents(page)).some(
          (event) => event.type === "unmounted" && event.product === "alpha",
        ),
      )
      .toBe(true);
    await page.goBack();
    await expect(settings).toBeVisible();
    await expectNotReloaded(page);
  });
}

test("restores the fallback header on browser Back from a combined header", async ({ page }) => {
  await page.route("**/__od/registry", async (route) => {
    const response = await route.fetch();
    const registry: Record<string, unknown> = await response.json();
    await route.fulfill({
      response,
      json: { ...registry, home: "/alpha/explore?productHeader" },
    });
  });
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto("/settings");
  await markPage(page);
  const brand = page.getByRole("banner").getByRole("link", { name: "OpenDesign" });
  await brand.click();
  const productHeader = page.getByRole("banner", { name: "Alpha header" });
  await expect(productHeader.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(productHeader).toHaveCount(0);
  await expect(brand).toBeVisible();
  await page.goForward();
  await expect(productHeader.getByRole("link", { name: "OpenDesign" })).toBeVisible();
  await expectNotReloaded(page);
  expect(errors).toEqual([]);
});

test("the shell switches products and follows the configured Pricing link", async ({ page }) => {
  await page.route("**/__od/registry", async (route) => {
    const response = await route.fetch();
    const registry = (await response.json()) as { links: Record<string, string> };
    await route.fulfill({
      response,
      json: { ...registry, links: { ...registry.links, pricing: "/beta/settings" } },
    });
  });

  await page.goto("/alpha");
  await expect(page.getByTestId("alpha-title")).toBeVisible();
  await markPage(page);
  const switcher = page.getByRole("combobox", { name: "Switch product" });
  const account = page.getByRole("button", { name: "Account" });
  await expect(switcher).toHaveValue("/alpha");
  await expect(switcher.getByRole("option", { name: "Hidden" })).toHaveCount(0);
  await expect(account).toBeDisabled();
  await expect(account).toHaveAttribute("data-od-status", "degraded");

  await switcher.selectOption({ label: "Beta" });
  await expect(page.getByTestId("beta-title")).toHaveText("Beta home");
  const pricing = page.getByRole("link", { name: "Pricing", exact: true });
  await expect(pricing).toHaveAttribute("href", "/beta/settings");
  await pricing.click();
  await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
  await expect(shellNav(page).getByRole("link", { name: "Beta settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("navigation", { name: "Breadcrumb" }).locator("[aria-current=page]"),
  ).toHaveText("Beta settings");
  await expectNotReloaded(page);
});

test("an unknown shell URL shows a 404 with a link back to the registry home", async ({ page }) => {
  await page.goto("/missing-page");
  const notFound = page.getByTestId("not-found");
  await expect(notFound.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page).toHaveURL(/\/missing-page$/);
  await markPage(page);
  await notFound.getByRole("link", { name: "Back to Explore" }).click();
  await expect(page).toHaveURL(/\/alpha\/explore$/);
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expectNotReloaded(page);
});

test("retries a slow registry before routing a product deep link", async ({ page }) => {
  let registryRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/__od/registry") registryRequests++;
  });
  await page.route(
    "**/__od/registry",
    async (route) => {
      await delay(5_500);
      await route.continue();
    },
    { times: 1 },
  );
  await page.goto("/alpha/explore");
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible({
    timeout: 10_000,
  });
  expect(registryRequests).toBe(2);
  await expect(page.getByTestId("not-found")).toHaveCount(0);
});

test("hands a delayed registry startup over to the product in the same document", async ({
  page,
}) => {
  const registry = Promise.withResolvers<void>();
  let intercepted = false;
  await page.route("**/__od/registry", async (route) => {
    intercepted = true;
    await registry.promise;
    await route.continue();
  });
  const deepLink = "/alpha/explore?from=bookmark#saved";
  try {
    await page.goto(deepLink, { waitUntil: "commit" });
    await expect.poll(() => intercepted).toBe(true);
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
    await expect(page.locator(".od-frame")).toHaveCount(0);
    await expect(productRoot(page)).toHaveCount(0);
    await markPage(page);
  } finally {
    registry.resolve();
  }

  await expect(shellNav(page)).toBeVisible();
  await expect(
    productRoot(page, "alpha").getByRole("heading", { name: "Alpha explore" }),
  ).toBeVisible();
  await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("registry-unavailable")).toHaveCount(0);
  await expect(page.getByTestId("not-found")).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === deepLink);
  await expectNotReloaded(page);
});

test("reloads the same deep link after the registry becomes available", async ({ page }) => {
  const deepLink = "/alpha/explore?from=bookmark#saved";
  await page.route("**/__od/registry", (route) => route.fulfill({ status: 503 }), { times: 2 });
  await page.goto(deepLink);
  const unavailable = page.getByTestId("registry-unavailable");
  await expect(unavailable).toBeVisible();
  await expect(page.getByTestId("not-found")).toHaveCount(0);
  await unavailable.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByRole("heading", { name: "Alpha explore" })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === deepLink);
});

test("back from shell settings remounts the original product route in the same document", async ({
  page,
}) => {
  const deepLink = "/alpha/explore?from=bookmark#saved";
  await page.goto(deepLink);
  const explore = productRoot(page, "alpha").getByRole("heading", { name: "Alpha explore" });
  await expect(explore).toBeVisible();
  await markPage(page);

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await expect(productRoot(page)).toHaveCount(0);
  await expect.poll(() => liveMounts(page)).toMatchObject({ alpha: 0 });
  await expectNotReloaded(page);

  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname + url.search + url.hash === deepLink);
  await expect(explore).toBeVisible();
  await expect(productRoot(page)).toHaveCount(1);
  await expect.poll(() => liveMounts(page)).toMatchObject({ alpha: 1 });
  await expectNotReloaded(page);
});
