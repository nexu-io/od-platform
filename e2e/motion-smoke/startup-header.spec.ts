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

for (const width of [390, 1440, 2000]) {
  test(`Motion keeps a single 46px header through cold startup at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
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
