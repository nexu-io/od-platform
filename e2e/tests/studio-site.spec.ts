import { expect, test } from "@playwright/test";
import { studioOrigin, studioGame, studioMotion } from "../../registry/studio.ts";

import { studioAddress } from "../env.ts";

test.use({ baseURL: studioAddress, serviceWorkers: "block" });

for (const app of [studioMotion, studioGame]) {
  test("mounts " + app.studio + " on the public studio path", async ({ page, baseURL }, info) => {
    const requests: string[] = [];
    let omitInline = false;
    await page.context().addCookies([
      {
        name: app === studioGame ? "om_session" : "omm_session",
        value: "local",
        domain: "open-design.ai",
        path: app.serviceBase,
        secure: true,
      },
    ]);
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== studioOrigin) return route.abort();
      requests.push(url.pathname);
      const local = new URL(baseURL!);
      local.pathname = url.pathname;
      local.search = url.search;
      const reply = await route.fetch({
        url: local.href,
        maxRedirects: 0,
        headers: await route.request().allHeaders(),
      });
      if (omitInline && route.request().resourceType() === "document") {
        const body = (await reply.text()).replace('id="od-public-registry"', 'id="omitted"');
        return route.fulfill({ response: reply, body });
      }
      await route.fulfill({ response: reply });
    });
    const home = studioOrigin + app.home;
    await page.goto(home);
    const fixture = page.locator("[data-service]");
    await expect(fixture).toHaveAttribute("data-service", app.serviceBase);
    await expect(fixture.locator("pre")).toHaveText(app.home);
    await page.screenshot({ path: info.outputPath(app.studio + ".png") });
    const link = page.getByRole("link", { name: "Editor", exact: true });
    await expect(link).toHaveAttribute("href", app.mountBase + "/editor");
    await link.click();
    await expect(fixture.locator("pre")).toHaveText(app.mountBase + "/editor");
    await page.goBack();
    await expect(fixture.locator("pre")).toHaveText(app.home);
    await page.goForward();
    await expect(fixture.locator("pre")).toHaveText(app.mountBase + "/editor");
    const deep = app.mountBase + "/editor/project-1?view=2#clip";
    omitInline = true;
    await page.goto(studioOrigin + deep);
    await expect(fixture.locator("pre")).toHaveText(deep);
    expect(requests).toContain(app.serviceBase + "/__od/registry");
    expect(
      JSON.parse((await page.locator("#od-public-registry").textContent()) ?? "null"),
    ).toMatchObject(app);
    expect(
      requests.some(
        (path) => path.startsWith(app.shellAssetPrefix + "/__od/") && path.endsWith("/App.js"),
      ),
    ).toBe(true);
    expect(
      requests.filter(
        (path) =>
          !path.startsWith(app.mountBase + "/") &&
          !path.startsWith(app.shellAssetPrefix + "/") &&
          !path.startsWith(app.serviceBase + "/"),
      ),
    ).toEqual([]);
  });
}
