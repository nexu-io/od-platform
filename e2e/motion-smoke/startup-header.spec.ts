import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { measureLayoutShifts } from "../tests/helpers.ts";

test.skip(
  motionSmoke.compatibility || Boolean(motionSmoke.baseURL),
  "Requires the current composed assets and the deterministic Motion fixture",
);

test("uses the signed-in shell account in the Motion header", async ({ page }) => {
  await page.goto("/motion/explore");
  const header = page.locator(".om-app-header");
  await header.getByRole("button", { name: "Account menu", exact: true }).click();
  await expect(header.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await expect(header.getByRole("link", { name: /Subscription & usage/u })).toBeVisible();
  await expect(
    header.getByRole("button", { name: "Sign in with OpenDesign", exact: true }),
  ).toHaveCount(0);
});

test("recovers shell navigation when the Motion entry never finishes downloading", async ({
  page,
}) => {
  const entry = Promise.withResolvers<void>();
  const requestedEntry = Promise.withResolvers<string>();
  await page.clock.install();
  await page.route("**/assets/App-*.js", async (route) => {
    requestedEntry.resolve(route.request().url());
    await entry.promise;
    await route.continue();
  });

  try {
    await page.goto("/motion/explore", { waitUntil: "commit" });
    await expect(page.locator('[data-od-product-pending="motion"]')).toBeAttached();
    await expect(page.locator('[data-od-startup="motion"]')).toBeVisible();
    await page.clock.runFor(30_500);
    await expect(page.getByTestId("product-notice")).toHaveAttribute("data-od-notice", "import");
    await expect(page.locator("[data-od-startup], [data-od-startup-style]")).toHaveCount(0);
    const settings = page.getByRole("banner").getByRole("link", { name: "Settings", exact: true });
    await expect(settings).toBeVisible();
    entry.resolve();
    await page.evaluate(
      async (url) => {
        await import(url);
      },
      await requestedEntry.promise,
    );
    await expect(page.getByTestId("product-notice")).toBeVisible();
    await expect(page.locator('[data-od-product="motion"]')).toHaveCount(0);
    await settings.press("Enter");
    await expect(page).toHaveURL(/\/settings$/);
  } finally {
    entry.resolve();
  }
});

test("loads the targeted Motion module while the negotiated locale is pending", async ({
  page,
}) => {
  const locale = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<string>();
  await page.route("**/assets/en-*.js", async (route) => {
    requested.resolve(route.request().url());
    await locale.promise;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "commit" });
    const url = new URL(await requested.promise);
    await expect(page.locator(`link[rel="modulepreload"][href="${url.pathname}"]`)).toHaveCount(1);
    await expect
      .poll(() =>
        page.evaluate(() => performance.getEntriesByName("od:product-import-start").length),
      )
      .toBe(1);
    expect(await page.evaluate(() => performance.getEntriesByName("od:locale-end").length)).toBe(0);
    await expect(page.locator('[data-od-product="motion"]')).toHaveCount(0);
    await expect(page.locator('[data-od-startup="motion"]')).toBeVisible();
  } finally {
    locale.resolve();
  }
  await expect(page.locator(".om-app-header")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => performance.getEntriesByName("od:product-visible-commit").length),
    )
    .toBe(1);
});

for (const path of ["/", "/#project/p1", "/?utm_source=fixture#project/p1"]) {
  test(`selects the startup route before the shell mounts for ${path}`, async ({ page }) => {
    const shell = Promise.withResolvers<void>();
    await page.route("**/assets/index-*.js", async (route) => {
      await shell.promise;
      await route.continue();
    });
    await page.addInitScript(() => {
      const sample = () => {
        const startup = document.querySelector('[data-od-startup="motion"]');
        if (startup)
          Reflect.set(
            window,
            "__odStartupFirstFrame",
            startup.getAttribute("data-od-startup-route"),
          );
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    try {
      const response = await page.goto(path, { waitUntil: "commit" });
      expect(await response?.text()).toContain(
        'data-od-startup="motion" data-od-startup-route="explore"',
      );
      await expect(page.locator('[data-od-startup="motion"]')).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => Reflect.get(window, "__odStartupFirstFrame")))
        .toBe(path === "/" ? "explore" : null);
      await expect(page.locator('[data-od-product="motion"]')).toHaveCount(0);
    } finally {
      shell.resolve();
    }
  });
}

test("never requests the Motion entry from shell-only routes", async ({ page }) => {
  const entries: string[] = [];
  page.on("request", (request) => {
    if (/\/assets\/App-[^/]+\.js$/.test(new URL(request.url()).pathname))
      entries.push(request.url());
  });
  await page.goto("/?page=settings");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await page.goto("/settings/appearance");
  await expect(page.getByRole("heading", { name: "Appearance", exact: true })).toBeVisible();
  await page.goto("/nonexistent");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await page.goto("/%6dotion/explore");
  await expect(page.getByTestId("not-found")).toBeVisible();
  expect(entries).toEqual([]);
});

test("keeps the injected product startup on a legacy settings redirect", async ({ page }) => {
  const entry = Promise.withResolvers<void>();
  const settingsRequests: string[] = [];
  page.on("request", (request) => {
    if (/\/assets\/SettingsPage-[^/]+\.js$/.test(new URL(request.url()).pathname))
      settingsRequests.push(request.url());
  });
  await page.route("**/assets/App-*.js", async (route) => {
    await entry.promise;
    await route.continue();
  });
  try {
    await page.goto("/settings/brand-kit", { waitUntil: "commit" });
    await expect(page).toHaveURL(/\/motion\/brand-kit$/);
    await expect(page.locator('[data-od-startup="motion"]')).toBeVisible();
    await expect(page.locator('[data-od-product-pending="motion"]')).toBeAttached();
    expect(settingsRequests).toEqual([]);
  } finally {
    entry.resolve();
  }
  await expect(page.locator(".om-app-header")).toBeVisible();
});

test("keeps the content crossfade without waiting on the unchanged root group", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    const observer = new PerformanceObserver((list) => {
      if (!list.getEntries().some(({ name }) => name === "od:transition-ready")) return;
      const root = document.documentElement;
      const style = (pseudo: string) => getComputedStyle(root, pseudo);
      Reflect.set(window, "__odTransitionDurations", {
        root: style("::view-transition-group(root)").animationDuration,
        oldRoot: style("::view-transition-old(root)").display,
        newRoot: style("::view-transition-new(root)").animationName,
        content: style("::view-transition-group(od-startup-content)").animationDuration,
      });
      observer.disconnect();
    });
    observer.observe({ type: "mark" });
  });
  await page.goto("/motion/explore");
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "__odTransitionDurations")))
    .toEqual({
      root: "0s",
      oldRoot: "none",
      newRoot: "none",
      content: "0.15s",
    });
  await expect
    .poll(() => page.evaluate(() => performance.getEntriesByName("od:transition-finished").length))
    .toBe(1);
  const menu = page.getByRole("button", { name: "Account menu", exact: true });
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
});

for (const width of [390, 1440, 2000]) {
  test(`Motion keeps a single 46px header through cold startup at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    // Keep the initial 10K label so a live star update cannot share a shift with the hero.
    await page.route("https://api.github.com/repos/nexu-io/openmotion", (route) =>
      route.fulfill({ json: { stargazers_count: 10_000 } }),
    );
    const entry = Promise.withResolvers<void>();
    await page.route("**/assets/App-*.js", async (route) => {
      await entry.promise;
      await route.continue();
    });
    let registryRequests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/__od/registry") registryRequests++;
    });

    const startup = page.locator('[data-od-startup="motion"]');
    try {
      await page.goto("/motion/explore", { waitUntil: "commit" });
      await expect(startup).toBeVisible();
      await expect(startup).toHaveAttribute("data-od-startup-route", "explore");
      await expect(page.locator(".od-boot")).toBeHidden();
      await expect(page.locator(".od-frame__header")).toBeHidden();
      await expect(page.getByText("Loading…", { exact: true })).toBeHidden();
      await info.attach("startup", {
        body: await page.screenshot({ clip: { x: 0, y: 0, width, height: 152 } }),
        contentType: "image/png",
      });
    } finally {
      entry.resolve();
    }

    const header = page.locator(".om-app-header");
    await expect(header).toBeVisible();
    await expect(startup).toHaveCount(0);
    await expect(header).toHaveCSS("height", "46px");
    await expect(header.locator(".om-app-brand")).toHaveCount(1);
    await expect(page.getByRole("banner")).toHaveCount(1);
    await expect(page.locator(".od-frame__header")).toHaveCount(0);
    expect(registryRequests).toBe(0);
    const result = await measureLayoutShifts(page);
    await info.attach("layout-shifts", {
      body: JSON.stringify(result),
      contentType: "application/json",
    });
    expect(result.headerCls).toBeLessThan(0.02);
    await info.attach("motion-header", {
      body: await header.screenshot(),
      contentType: "image/png",
    });
  });
}
