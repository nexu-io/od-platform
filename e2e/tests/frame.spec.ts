import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type Page } from "@playwright/test";
import { expectNotReloaded, liveMounts, markPage, productRoot, shellNav } from "./helpers.ts";

async function injectAlphaStartup(page: Page) {
  await page.route("**/alpha/explore?*", async (route) => {
    const response = await route.fetch();
    const registry = await route.fetch({ url: new URL("/__od/registry", response.url()).href });
    const html = (await response.text()).replace(
      '<div id="root"></div>',
      `<div id="root"><div data-od-startup="alpha" role="status"><header>Alpha startup</header>
       <div data-od-startup-content>Alpha content loading</div></div></div><style data-od-startup-style></style>
       <script type="application/json" id="od-public-registry">${await registry.text()}</script>`,
    );
    await route.fulfill({ response, body: html });
  });
  return page.locator('[data-od-startup="alpha"]');
}

test("keeps startup, the mounted product and Settings inside the landscape safe area", async ({
  context,
  page,
}) => {
  const landscape = { width: 874, height: 402 };
  await page.setViewportSize(landscape);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { left: 62, right: 24, bottom: 20 },
  });
  const startup = await injectAlphaStartup(page);
  await page.goto("/alpha/explore?emptyMain&productHeader", { waitUntil: "commit" });
  await expect(startup).toHaveCSS("padding", "0px 24px 20px 62px");
  const root = productRoot(page, "alpha");
  await root.locator("main").evaluate((element) => {
    element.textContent = "Alpha workspace ready";
  });
  await expect(startup).toHaveCount(0);
  await expect(root).toHaveCSS("width", "788px");
  await expect(root).toHaveCSS("height", "382px");
  await expect.poll(async () => (await root.boundingBox())?.x).toBe(62);

  await cdp.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { left: 24, right: 62, bottom: 20 },
  });
  await expect.poll(async () => (await root.boundingBox())?.x).toBe(24);
  await page
    .getByRole("banner", { name: "Alpha header" })
    .getByRole("link", { name: "Settings", exact: true })
    .press("Enter");
  const back = page.getByRole("button", { name: "Go back", exact: true });
  await expect(back).toBeVisible();
  const frame = page.locator(".od-frame");
  await expect(frame).toHaveCSS("padding", "0px 62px 20px 24px");
  await expect.poll(async () => (await back.boundingBox())?.x).toBeGreaterThan(24);
  await page.getByRole("link", { name: "Skip to main content" }).focus();
  await expect(page.getByRole("link", { name: "Skip to main content" })).toHaveCSS("left", "32px");

  await page.setViewportSize({ width: landscape.height, height: landscape.width });
  await expect(frame).toHaveCSS("padding", "0px");
  await cdp.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { left: 0, right: 0, bottom: 0 },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(frame).toHaveCSS("padding", "0px");
});

test("uses the injected registry and keeps the first HTML until the product header is ready", async ({
  page,
}) => {
  let registryRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/__od/registry") registryRequests++;
  });
  const startup = await injectAlphaStartup(page);
  await page.goto("/alpha/explore?productHeader&mountDelay=1800", { waitUntil: "commit" });
  const mounted = page.getByRole("banner", { name: "Alpha header" });
  await expect(startup.getByText("Alpha startup")).toBeVisible();
  await expect(page.locator(".od-product-host[data-od-preparing]")).toBeAttached();
  await expect(startup).toBeVisible();
  await expect(page.locator(".od-boot, .od-frame__header, .od-breadcrumb")).toHaveCount(3);
  for (const selector of [".od-boot", ".od-frame__header", ".od-breadcrumb"]) {
    await expect(page.locator(selector)).toBeHidden();
  }
  await expect(page.getByText("Loading…", { exact: true })).toBeHidden();
  await expect(mounted).toBeVisible();
  await expect(startup).toHaveCount(0);
  await expect(page.locator("style[data-od-startup-style]")).toHaveCount(0);
  expect(registryRequests).toBe(0);
});

for (const withHeader of [false, true]) {
  test(`waits for product content when the main starts empty (integrated header: ${withHeader})`, async ({
    page,
  }) => {
    const startup = await injectAlphaStartup(page);
    await page.goto(
      withHeader ? "/alpha/explore?emptyMain&productHeader" : "/alpha/explore?emptyMain",
      {
        waitUntil: "commit",
      },
    );
    const main = productRoot(page, "alpha").locator("main");
    await expect(main).toBeAttached();
    await expect(startup).toBeVisible();

    await main.evaluate((element) => {
      element.textContent = "Alpha workspace ready";
    });
    await expect(startup).toHaveCount(0, { timeout: 2500 });
    await expect(page.getByRole("main")).toHaveCount(1);
    await expect(page.getByRole("main")).toHaveText("Alpha workspace ready");
    await expect(page.getByRole("banner")).toHaveCount(1);
    await expect(page.locator(".od-frame__header")).toHaveCount(withHeader ? 0 : 1);
    await expect(
      page.getByRole("banner").getByRole("link", { name: "Settings", exact: true }),
    ).toBeVisible();
  });
}

test("restores usable shell navigation if the product mount times out", async ({ page }) => {
  const startup = await injectAlphaStartup(page);
  await page.clock.install();
  await page.goto("/alpha/explore?productHeader&mountDelay=15000", { waitUntil: "commit" });
  await expect(productRoot(page, "alpha")).toBeAttached();
  await expect(startup).toBeVisible();

  await page.clock.runFor(10_500);
  await expect(startup).toHaveCount(0);
  await expect(page.locator("style[data-od-startup-style]")).toHaveCount(0);
  await expect(page.getByTestId("product-notice")).toHaveAttribute("data-od-notice", "mount");
  const settings = page.getByRole("banner").getByRole("link", { name: "Settings", exact: true });
  await expect(settings).toBeVisible();
  await settings.focus();
  await settings.press("Enter");
  await expect(page).toHaveURL(/\/settings$/);
});

test("keeps product header ownership while a modal makes the workspace inaccessible", async ({
  page,
}) => {
  await page.goto("/alpha/explore?productHeader");
  const header = page.getByRole("banner", { name: "Alpha header" });
  await expect(header.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
  const content = productRoot(page, "alpha");
  await content.evaluate((element) => {
    element.setAttribute("inert", "");
    element.setAttribute("aria-hidden", "true");
  });
  await expect(header).toHaveCount(0);
  await expect(page.locator(".od-frame__header")).toHaveCount(0);
  await expect(page.locator(".od-frame__main")).not.toHaveAttribute("role", "main");
  await content.evaluate((element) => {
    element.removeAttribute("inert");
    element.removeAttribute("aria-hidden");
  });
  await expect(header.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
});

test("restores the shell header when only the product banner is inaccessible", async ({ page }) => {
  await page.goto("/alpha/explore?productHeader");
  const header = page.locator(".alpha-header");
  await expect(header.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
  await header.evaluate((element) => {
    element.setAttribute("inert", "");
    element.setAttribute("aria-hidden", "true");
  });

  const main = page.getByRole("main");
  await expect(header).toBeHidden();
  await expect(
    page.getByRole("banner").getByRole("link", { name: "Settings", exact: true }),
  ).toBeVisible();
  await expect(main).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main).toBeFocused();

  await header.evaluate((element) => {
    element.removeAttribute("inert");
    element.removeAttribute("aria-hidden");
  });
  await expect(header.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
  await expect(page.locator(".od-frame__header")).toHaveCount(0);
});

test("restores a product's scroll position when Back returns from Settings", async ({ page }) => {
  await page.goto("/alpha/explore?productHeader");
  await page.addStyleTag({
    content:
      '[data-od-product="alpha"] > main { height: 50vh; overflow: auto; } [data-od-product="alpha"] > main::after { content: ""; display: block; height: 1600px; }',
  });
  const root = productRoot(page, "alpha");
  const main = root.getByRole("main");
  const settings = page.getByRole("banner").getByRole("link", { name: "Settings", exact: true });
  await expect(settings).toBeVisible();
  await main.evaluate((element) => {
    element.scrollTop = 720;
  });
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(720);
  await markPage(page);
  await settings.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(root).toHaveCount(0);
  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await expect(page).toHaveURL(/\/alpha\/explore\?productHeader$/);
  await expect(settings).toBeVisible();
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(720);
  await expect(main).toHaveCSS("overflow-anchor", "none");
  await main.dispatchEvent("wheel");
  await expect(main).toHaveCSS("overflow-anchor", "auto");
  await expectNotReloaded(page);
});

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
  const scripts = Promise.withResolvers<void>();
  const registry = Promise.withResolvers<void>();
  let intercepted = false;
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "script") await scripts.promise;
    await route.continue();
  });
  await page.route("**/__od/registry", async (route) => {
    intercepted = true;
    await registry.promise;
    await route.continue();
  });
  const deepLink = "/alpha/explore?from=bookmark#saved";
  const boot = page.locator(".od-boot[role='status']");
  const label = boot.getByText("Opening OpenDesign…", { exact: true });
  const mark = boot.locator(".od-boot__mark");
  try {
    await page.goto(deepLink, { waitUntil: "commit" });
    await expect(label).toBeVisible();
    await expect(mark).toBeVisible();
    await expect(mark).toHaveCSS("animation-name", "od-boot-breathe");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(mark).toHaveCSS("animation-name", "none");

    scripts.resolve();
    await expect.poll(() => intercepted).toBe(true);
    await expect(boot).toBeVisible();
    await expect(page.locator(".od-frame")).toHaveCount(0);
    await expect(productRoot(page)).toHaveCount(0);
    await markPage(page);
  } finally {
    scripts.resolve();
    registry.resolve();
  }

  await expect(shellNav(page)).toBeVisible();
  await expect(
    productRoot(page, "alpha").getByRole("heading", { name: "Alpha explore" }),
  ).toBeVisible();
  await expect(page.locator(".od-boot")).toBeHidden();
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
