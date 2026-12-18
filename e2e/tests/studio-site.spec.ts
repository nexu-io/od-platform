import { expect, test, type Route } from "@playwright/test";
import { studioOrigin, studioGame, studioMotion } from "../../registry/studio.ts";

import { storeValues } from "./helpers.ts";
import { studioAddress } from "../env.ts";

test.use({ baseURL: studioAddress, serviceWorkers: "block" });

for (const app of [studioMotion, studioGame]) {
  test("mounts " + app.studio + " on the public studio path", async ({ page, baseURL }, info) => {
    const requests: string[] = [];
    let omitInline = false;
    let listUnavailable = app === studioMotion;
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
      if (listUnavailable && url.pathname === "/studio/_api/site/cloud-api/super-agent/chats") {
        listUnavailable = false;
        return route.fulfill({ status: 503 });
      }
      const reply = await localResponse(route, url, baseURL!);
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
    const motion = app === studioMotion;
    const side = page.locator(".od-side");
    if (motion) {
      await expect(fixture).toHaveAttribute("data-od-site-sidebar", "true");
      await expect(side.locator(".od-side-motionStudio")).toHaveAttribute("aria-current", "page");
      await side.getByRole("button", { name: /Retry|重试/ }).click();
      await expect(side.getByText("Studio draft")).toBeVisible();
      await expect(side.getByText(/__opengame_publish_bg__/)).toHaveCount(0);
      await expect(side.getByText("Studio draft").locator("..")).toHaveAttribute(
        "href",
        /\/studio\/agent\/demo-task\?returnTo=/,
      );
      await expect(side.locator(".od-side-offer a")).toHaveAttribute(
        "href",
        /\/studio\/settings\/subscription\?returnTo=/,
      );
      await side.locator(".od-side-user").click();
      await expect(side.locator(".od-side-panel .od-account-name")).toHaveText("Local");
      await page.keyboard.press("Escape");
      await expect(side.getByText("Playable")).toBeVisible();
    } else await expect(side).toHaveCount(0);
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
    if (motion) {
      for (const [item, path] of Object.entries({
        create: "/studio/agent",
        explore: "/studio/explore",
        library: "/studio/assets",
        gameStudio: "/studio/game/",
        designStudio: "/studio/design",
        image: "/studio/create/text-to-image",
        video: "/studio/create/text-to-video",
      })) {
        const target = new URL((await side.locator(".od-side-" + item).getAttribute("href"))!);
        expect(target.origin + target.pathname).toBe(studioOrigin + path);
        expect(target.searchParams.getAll("returnTo")).toEqual([deep]);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".od-side-bar button").first().click();
      const drawer = page.locator(".od-side-drawer");
      await drawer.locator("button[aria-expanded]").first().click();
      await expect(drawer.locator(".od-side-motionStudio")).toHaveAttribute("aria-current", "page");
      await drawer.locator(".od-side-motionStudio").click();
      await expect(drawer).toBeHidden();
      await expect(fixture.locator("pre")).toHaveText(app.home);
    }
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
          !(motion && path === "/studio/_api/site/cloud-api/super-agent/chats") &&
          !path.startsWith(app.mountBase + "/") &&
          !path.startsWith(app.shellAssetPrefix + "/") &&
          !path.startsWith(app.serviceBase + "/"),
      ),
    ).toEqual([]);
  });
}

async function localResponse(route: Route, url: URL, baseURL: string) {
  const local = new URL(baseURL);
  local.pathname = url.pathname;
  local.search = url.search;
  return route.fetch({
    url: local.href,
    maxRedirects: 0,
    headers: await route.request().allHeaders(),
  });
}

for (const scenario of ["guest", "cooldown", "silent login"]) {
  test("mounts Studio Game after " + scenario, async ({ page, baseURL }) => {
    const auth = studioGame.services.auth;
    const deep =
      scenario === "guest" ? studioGame.home : studioGame.home + "?game=community-demo#play";
    const documents: string[] = [];
    const logins: URL[] = [];
    await page.context().route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== studioOrigin) return route.abort();
      if (url.pathname === "/")
        return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
      if (request.isNavigationRequest() && request.frame() === page.mainFrame())
        documents.push(url.pathname);
      if (url.pathname === auth + "/login") {
        logins.push(url);
        const silent = url.searchParams.get("prompt") === "none";
        if (!silent || scenario === "silent login")
          await page.context().addCookies([
            {
              name: "om_session",
              value: "local",
              domain: url.hostname,
              path: "/studio",
              secure: true,
            },
          ]);
        return route.fulfill({
          contentType: "text/html",
          body: '<script>location.replace(new URLSearchParams(location.search).get("returnTo"))</script>',
        });
      }
      return route.fulfill({ response: await localResponse(route, url, baseURL!) });
    });
    if (scenario === "cooldown") {
      await page.goto(studioOrigin);
      await storeValues(page, "session", {
        "od.shell.v1.auth.studio-handoff-at": String(Date.now()),
      });
    }
    await page.goto(studioOrigin + deep);
    const fixture = page.locator("[data-service] pre");
    await expect(fixture).toHaveText(deep);
    expect(documents).toEqual([studioGame.home]);
    expect(logins).toHaveLength(1);
    expect(logins[0]!.searchParams.get("prompt")).toBe("none");
    expect(logins[0]!.searchParams.get("returnTo")).toBe(auth + "/silent-complete");
    if (scenario !== "silent login") {
      const login = page.getByRole("button", { name: "Sign in", exact: true });
      await expect(login).toBeVisible();
      if (scenario === "guest") return;
      await login.click();
      await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
      expect(logins).toHaveLength(2);
      expect(logins[1]!.searchParams.get("returnTo")).toBe(deep);
      expect(logins[1]!.searchParams.has("prompt")).toBe(false);
      await expect(fixture).toHaveText(deep);
    }
    await expect(page.locator(".od-account-name")).toHaveText("Local");
  });
}
