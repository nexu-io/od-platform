import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { expectNotReloaded, markPage, productRoot, shellNav } from "../tests/helpers.ts";

test(
  "refuses Motion with a missing required capability and keeps shell routes usable",
  {
    tag: "@capability-refusal",
  },
  async ({ page }) => {
    const errors: string[] = [];
    const motionChunks: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (/\/(?:App|Motion[^/]*Host)-[^/]+\.js$/.test(pathname)) motionChunks.push(pathname);
    });

    await page.goto("/motion/explore");
    const notice = page.getByTestId("product-notice");
    const mount = productRoot(page, "motion");
    await expect(notice).toHaveAttribute("data-od-notice", "refused");
    await expect(notice).toContainText(`does not offer ${motionSmoke.requiredCapability}`);
    await expect(mount).toHaveCount(0);
    const registry = await page.request.get("/__od/registry");
    expect(registry.status()).toBe(200);

    await markPage(page);
    await page
      .locator(".od-frame__header")
      .getByRole("link", { name: "Settings", exact: true })
      .click();
    await page.getByRole("link", { name: "Appearance", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/appearance$/);
    await expectNotReloaded(page);
    const html = page.locator("html");
    const theme = (await html.getAttribute("data-theme")) === "dark" ? "light" : "dark";
    await page.getByLabel("Theme", { exact: true }).selectOption(theme);
    await expect(html).toHaveAttribute("data-theme", theme);

    await page.goto("/nonexistent");
    await expect(page.getByTestId("not-found")).toBeVisible();
    await markPage(page);
    await shellNav(page).getByRole("link", { name: "Motion Studio" }).click();
    await expect(page).toHaveURL(/\/motion$/);
    await expectNotReloaded(page);
    await expect(notice).toHaveAttribute("data-od-notice", "refused");
    await expect(mount).toHaveCount(0);
    expect(motionChunks).toEqual([]);
    expect(errors).toEqual([]);
  },
);
