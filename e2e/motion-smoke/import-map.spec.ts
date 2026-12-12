import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";

test.skip(!motionSmoke.motionStore, "Requires the independent Motion artifact and active pointer");

for (const path of ["/motion/explore", `/motion/editor/${motionSmoke.mockProjectId}`]) {
  test(`loads Motion from the document import map and reuses style preloads on ${path}`, async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "stylesheet") requests.push(request.url());
    });
    await page.goto(path);
    const ready =
      path === "/motion/explore"
        ? page.getByRole("navigation", { name: "Explore", exact: true })
        : page.getByTestId("header-export");
    await expect(ready).toBeVisible();
    const styles = await page
      .locator('link[rel="preload"][as="style"][href^="/__od/motion/"]')
      .evaluateAll((links: HTMLLinkElement[]) =>
        links.map(({ href, crossOrigin }) => ({ href, crossOrigin })),
      );
    expect(styles.map(({ crossOrigin }) => crossOrigin)).toEqual([null, "anonymous"]);
    for (const { href } of styles) {
      expect(
        requests.filter((url) => url === href),
        href,
      ).toHaveLength(1);
    }
  });
}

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
