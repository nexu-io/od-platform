import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";

test.skip(!motionSmoke.motionStore, "Requires the independent Motion artifact and active pointer");

const projectId = motionSmoke.projectId ?? motionSmoke.mockProjectId;
for (const path of ["/motion/explore", `/motion/editor/${encodeURIComponent(projectId)}`]) {
  test(`loads Motion from the document import map and reuses style preloads on ${path}`, async ({
    page,
  }) => {
    const stylesheets: { url: string; status: number }[] = [];
    page.on("response", (response) => {
      if (response.request().resourceType() === "stylesheet")
        stylesheets.push({ url: response.url(), status: response.status() });
    });
    await page.goto(path);
    const ready =
      path === "/motion/explore"
        ? page.getByRole("navigation", { name: "Explore", exact: true })
        : page.getByTestId("header-export");
    await expect(ready).toBeVisible();
    const styles = await page.evaluate(() => {
      const release = JSON.parse(document.getElementById("od-motion-release")!.textContent) as {
        styles: string[];
      };
      const applied = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
      return [
        ...document.querySelectorAll<HTMLLinkElement>(
          'link[rel="preload"][as="style"][href^="/__od/motion/"]',
        ),
      ].map(({ href, crossOrigin }) => {
        const entry = release.styles.includes(new URL(href).pathname);
        const link = applied.find((item) => item.href === href && item.sheet);
        return { href, entry, crossOrigin, appliedMode: link?.crossOrigin };
      });
    });
    expect(styles.some(({ entry }) => entry)).toBe(true);
    expect(styles.some(({ entry }) => !entry)).toBe(true);
    for (const { href, entry, crossOrigin, appliedMode } of styles) {
      expect(crossOrigin, href).toBe(entry ? null : "anonymous");
      expect(appliedMode, href).toBe(crossOrigin);
      expect(stylesheets.filter(({ url }) => url === href)).toEqual([{ url: href, status: 200 }]);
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
