import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";

test.skip(!motionSmoke.motionStore, "Requires the independent Motion artifact and active pointer");

test("loads Motion from the document import map and retries a failed entry", async ({ page }) => {
  let deny = true;
  await page.route("**/__od/motion/**/App-*.js", async (route) => {
    if (deny) await route.fulfill({ status: 404 });
    else await route.continue();
  });
  await page.goto("/motion/explore");
  const notice = page.getByTestId("product-notice");
  await expect(notice).toHaveAttribute("data-od-notice", "import");
  await expect(notice).toContainText(/Motion release [a-f0-9]{12}/);
  deny = false;
  await notice.getByRole("button", { name: "Reload this page" }).click();
  await expect(page.locator(".om-app-header")).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(page.locator("script[type=importmap]")).toHaveCount(1);
});
