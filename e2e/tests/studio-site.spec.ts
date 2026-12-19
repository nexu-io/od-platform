import { productionOrigin } from "../../registry/production-site.ts";
import draftKeys from "../../registry/studio-draft-keys.json" with { type: "json" };
import { expect, test, type Route } from "@playwright/test";
import { studioTasks } from "../../registry/studio-sidebar.ts";
import { studioOrigin, studioGame, studioMotion } from "../../registry/studio.ts";

import { storeValues, storedValues } from "./helpers.ts";
import { studioAddress } from "../env.ts";

test.use({ baseURL: studioAddress, serviceWorkers: "block" });

for (const app of [studioMotion, studioGame]) {
  test("mounts " + app.studio + " on the public studio path", async ({ page, baseURL }, info) => {
    const requests: string[] = [];
    let omitInline = false;
    let listUnavailable = app === studioMotion;
    await page.context().addCookies([
      ...(app === studioMotion
        ? [
            {
              name: "om_session",
              value: "local",
              domain: "open-design.ai",
              path: "/studio",
              secure: true,
            },
          ]
        : []),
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
      if (url.pathname === "/studio/explore") {
        expect(await route.request().headerValue("cookie")).toBeNull();
        expect(await route.request().headerValue("referer")).toBeNull();
      }
      if (listUnavailable && url.pathname === studioTasks) {
        listUnavailable = false;
        return route.fulfill({ status: 502 });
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
      const pinned = side
        .getByRole("region", { name: "Pinned" })
        .getByRole("link", { name: "Studio draft" });
      await expect(pinned).toBeVisible();
      await pinned.focus();
      await page.keyboard.press("Tab");
      await expect(
        side.getByRole("region", { name: "Tasks" }).getByRole("link", { name: "Latest sketch" }),
      ).toBeFocused();
      await expect(side.locator(".od-side-designStudio")).toBeVisible();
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
      await expect(side.getByText("Playable")).toHaveCount(0);
      await side.locator(".od-side-head button").first().click();
      await page.getByRole("searchbox").fill("design");
      await expect(page.getByRole("dialog").locator(".od-side-designStudio")).toBeVisible();
      await page.getByRole("searchbox").fill("draft");
      await expect(page.getByRole("dialog").getByText("Studio draft")).toBeVisible();
      await page.getByRole("dialog").getByRole("button").click();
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
        designStudio: "/studio/agent",
        image: "/studio/create/text-to-image",
        video: "/studio/create/text-to-video",
      })) {
        const target = new URL((await side.locator(".od-side-" + item).getAttribute("href"))!);
        expect(target.origin + target.pathname).toBe(studioOrigin + path);
        if (["explore", "image", "video"].includes(item))
          expect(target.searchParams.get("entry")).toBe("workspace");
        if (item === "designStudio") {
          expect(target.searchParams.get("mode")).toBe("design");
          expect(target.searchParams.get("scene")).toBe("prototype");
        }
        expect(target.searchParams.getAll("returnTo")).toEqual([deep]);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".od-side-bar button").first().click();
      const drawer = page.locator(".od-side-drawer");
      await drawer.locator("button[aria-expanded]").first().click();
      await expect(drawer.locator(".od-side-motionStudio")).toHaveAttribute("aria-current", "page");
      await expect(drawer.locator(".od-side-designStudio")).toHaveCount(0);
      await expect(drawer.locator(".od-side-studios .od-side-row")).toHaveCount(6);
      await expect(drawer.locator(".od-side-motionStudio")).toContainText("Top");
      await drawer.locator(".od-side-motionStudio").click();
      await expect(drawer).toBeHidden();
      await expect(fixture.locator("pre")).toHaveText(app.home + "?mode=motion");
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
          !(motion && [studioTasks, "/studio/explore"].includes(path)) &&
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

for (const forward of [true, false]) {
  test(
    "protects private history and available exits with forwarding " + forward,
    async ({ page, baseURL }) => {
      await page.context().addCookies([
        {
          name: "om_session",
          value: "local",
          domain: "open-design.ai",
          path: "/studio",
          secure: true,
        },
        {
          name: "omm_session",
          value: "local",
          domain: "open-design.ai",
          path: studioMotion.serviceBase,
          secure: true,
        },
      ]);
      if (forward) await page.clock.install();
      let reads = 0;
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== studioOrigin) return route.abort();
        if (url.pathname === studioTasks) {
          reads++;
          if (reads === 1)
            return route.fulfill({
              json: {
                conversations: [
                  { id: "active", title: "Active draft", state: "running", updatedAt: 1 },
                ],
              },
            });
          if (reads === 2) return route.fulfill({ status: 502 });
          if (reads === 3)
            return route.fulfill({
              json: { conversations: [{ id: "active", title: "Completed draft", updatedAt: 2 }] },
            });
          if (reads === 4) return route.fulfill({ status: 503 });
          if (reads === 5)
            return route.fulfill({
              json: { conversations: [{ id: "other", title: "Reverified draft", updatedAt: 3 }] },
            });
          return route.fulfill({ status: 403 });
        }
        if (url.pathname === "/studio/explore") {
          expect(forward).toBe(true);
          return route.fulfill({
            contentType: "text/html",
            body: '<head><meta name="cloud-features" content="gameStudio"></head>',
          });
        }
        const response = await localResponse(route, url, baseURL!);
        if (!forward && route.request().resourceType() === "document") {
          const body = (await response.text()).replace('id="od-public-registry"', 'id="omitted"');
          return route.fulfill({ response, body });
        }
        if (!forward && url.pathname.endsWith("/__od/registry")) {
          const config = await response.json();
          config.sidebar = {
            frames: [studioMotion.studio],
            items: { motionStudio: studioMotion.mountBase },
          };
          return route.fulfill({ json: config });
        }
        return route.fulfill({ response });
      });
      await page.goto(studioOrigin + studioMotion.home + "editor");
      const side = page.locator(".od-side");
      await expect(side).toBeVisible();
      if (!forward) {
        await expect(side.locator(".od-side-offer")).toHaveCount(0);
        await side.locator(".od-side-user").click();
        await expect(side.locator(".od-side-panel a")).toHaveCount(0);
        await expect(side.locator(".od-account-name")).toBeVisible();
        await page.keyboard.press("Escape");
        await side.locator(".od-side-home").click();
        await expect(page).toHaveURL(studioOrigin + studioMotion.home);
        expect(reads).toBe(0);
        return;
      }
      await expect(side.getByText("Active draft")).toBeVisible();
      await page.locator("body").dispatchEvent("focus", { bubbles: true });
      await expect.poll(() => reads).toBe(2);
      const retry = side.getByRole("button", { name: "Retry" });
      await expect(retry).toBeVisible();
      await expect(side.getByText("Active draft")).toBeVisible();
      await page.locator("body").dispatchEvent("visibilitychange", { bubbles: true });
      await page.clock.fastForward(2100);
      await expect(side.getByText("Completed draft")).toBeVisible();
      expect(reads).toBe(3);
      await page.clock.fastForward(6000);
      await page.locator("body").dispatchEvent("focus", { bubbles: true });
      await expect(side.getByText("Completed draft")).toHaveCount(0);
      expect(reads).toBe(4);
      await expect(side.locator(".od-side-designStudio")).toHaveCount(0);
      await page.keyboard.press("Control+k");
      await page.getByRole("searchbox").fill("design");
      await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(0);
      await page.getByRole("searchbox").fill("draft");
      await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(0);
      await page.getByRole("dialog").getByRole("button").click();
      await retry.click();
      await expect(side.getByText("Reverified draft")).toBeVisible();
      await page.locator("body").dispatchEvent("focus", { bubbles: true });
      await expect(side.getByText("Reverified draft")).toHaveCount(0);
      await expect(retry).toBeVisible();
      expect(reads).toBe(6);
      await page.unrouteAll({ behavior: "wait" });
    },
  );
}

test("guests open Studio Motion and sign in only when they open the editor", async ({
  page,
  baseURL,
}) => {
  const auth = studioMotion.services.auth;
  const logins: URL[] = [];
  const documents: string[] = [];
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== studioOrigin) return route.abort();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documents.push(url.pathname);
    if (url.pathname === auth + "/login") {
      logins.push(url);
      if (url.searchParams.get("prompt") !== "none")
        return route.fulfill({ contentType: "text/html", body: "<h1>Account login</h1>" });
      return route.fulfill({
        contentType: "text/html",
        body: '<script>location.replace(new URLSearchParams(location.search).get("returnTo") + "?od_sso=login_required")</script>',
      });
    }
    if (url.pathname === studioGame.services.auth + "/me") return route.fulfill({ status: 401 });
    return route.fulfill({ response: await localResponse(route, url, baseURL!) });
  });
  await page.goto(studioOrigin + studioMotion.mountBase);
  await expect(page.locator("[data-service]")).toHaveAttribute(
    "data-service",
    studioMotion.serviceBase,
  );
  await expect(page.getByRole("img", { name: "Studio template" })).toHaveJSProperty(
    "naturalWidth",
    120,
  );
  await page.evaluate(() => history.pushState(null, "", "?templates=1"));
  await expect(page.getByRole("img", { name: "Studio template" })).toBeVisible();
  expect(documents).toEqual([studioMotion.mountBase]);
  expect(logins).toHaveLength(1);
  expect(logins[0]!.searchParams.get("prompt")).toBe("none");
  await page.getByRole("link", { name: "Editor", exact: true }).click();
  await expect(page.locator("[data-service]")).toHaveCount(0);
  await expect(page.getByText("Sign in to continue")).toBeVisible();
  await page.getByRole("button", { name: "Continue signing in to Motion" }).click();
  await expect(page.getByRole("heading", { name: "Account login" })).toBeVisible();
  expect(logins).toHaveLength(2);
  expect(logins[1]!.searchParams.has("prompt")).toBe(false);
  expect(logins[1]!.searchParams.get("returnTo")).toBe(studioMotion.mountBase + "/editor");
});

const legacyHost = "https://legacy.studio.invalid";
const mergedHost = "https://merged.studio.invalid";

for (const scenario of [
  "guest",
  "matched",
  "changed",
  "attachment",
  "tampered",
  "oversize",
  "legacy only",
  "opted out",
  "products over limit",
  "newer draft",
  "guest switched",
  "expired carry",
  "pending intent",
]) {
  test("draft carry in one tab: " + scenario, async ({ page, baseURL }, info) => {
    const scoped = [
      "matched",
      "changed",
      "legacy only",
      "opted out",
      "products over limit",
      "expired carry",
      "pending intent",
    ].includes(scenario);
    let recovered = false;
    const handoff = studioGame.services.auth + "/legacy-handoff/start";
    const start = studioGame.services.auth + "/draft-carry/start";
    const complete = studioGame.services.auth + "/draft-carry/complete";
    const requests: string[] = [];
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (![legacyHost, mergedHost].includes(url.origin)) return route.abort();
      const path = url.pathname;
      requests.push(path);
      if (path === "/" || path === "/studio/")
        return route.fulfill({
          contentType: "text/html",
          body: '<a href="' + start + '">Recover</a>',
        });
      if (path === handoff) {
        expect(scenario).toBe("legacy only");
        expect(url.searchParams.get("returnTo")).toBe("/studio/draft-recovery");
        expect(recovered).toBe(false);
        recovered = true;
        return route.fulfill({
          contentType: "text/html",
          body: '<script>location.replace("/studio/draft-recovery#og_carry=ignored")</script>',
        });
      }
      if (path === "/auth/me" || path === studioGame.services.auth + "/me") {
        if (!scoped && (url.origin === legacyHost || scenario !== "guest switched"))
          return route.fulfill({ status: 401 });
        if (
          url.origin === mergedHost &&
          !recovered &&
          ["legacy only", "opted out"].includes(scenario)
        )
          return route.fulfill({ status: 401 });
        const id = scenario === "changed" && url.origin === mergedHost ? "bob" : "alice";
        return route.fulfill({
          json: {
            authenticated: true,
            authMode: "oidc",
            authMethod: "session_cookie",
            user: { id, appUserId: id },
            activeWorkspaceId: "ws",
          },
        });
      }
      expect(request.isNavigationRequest()).toBe(true);
      const original = await request.allHeaders();
      const headers = {
        ...original,
        ...(original.origin && {
          origin: original.origin
            .replace(legacyHost, productionOrigin)
            .replace(mergedHost, studioOrigin),
        }),
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        "sec-fetch-site": path === start ? "same-origin" : "same-site",
      };
      let postData: string | undefined;
      if (path === complete) {
        const body = request.postData() ?? "";
        expect(body).toMatch(/^box=[\w-]+$/u);
        expect(body).not.toContain("original draft");
        if (scenario === "tampered")
          postData = body.slice(0, 8) + (body[8] === "A" ? "B" : "A") + body.slice(9);
      }
      const response = await route.fetch({
        url: baseURL + path,
        headers,
        maxRedirects: 0,
        ...(postData && { postData }),
      });
      expect(response.status(), path).toBe(200);
      const rewrite = (value: string) =>
        value.replaceAll(productionOrigin, legacyHost).replaceAll(studioOrigin, mergedHost);
      const policy = response.headers()["content-security-policy"]!;
      return route.fulfill({
        response,
        headers: { ...response.headers(), "content-security-policy": rewrite(policy) },
        body: rewrite(await response.text()),
      });
    });
    await page.goto(legacyHost);
    const length = scenario === "oversize" ? 3_200_000 : 70000;
    const text = "original draft" + "x".repeat(length);
    if (scoped) {
      await storeValues(page, "local", {
        [draftKeys.scopeKey]: "alice:ws",
        [draftKeys.homeKey]: text,
        [draftKeys.libraryKey]: JSON.stringify(
          Array.from({ length: scenario === "products over limit" ? 501 : 10 }, (_, index) => ({
            id: "p" + index,
            name: "Demo",
            images: [],
            description: "large".repeat(150),
          })),
        ),
      });
    } else {
      await storeValues(page, "session", {
        [draftKeys.guestKey]: JSON.stringify({
          text,
          savedAt: Date.now(),
          autoResume: true,
          ...(scenario === "attachment" && { image: "blob:local-only" }),
        }),
      });
    }
    if (scenario === "guest switched")
      await storeValues(page, "session", {
        [draftKeys.pendingKey]: JSON.stringify({
          homeDraftSnapshot: "private",
          instruction: "unsent",
          savedAt: Date.now(),
          idempotencyKey: "unique",
        }),
      });
    const marker = "od:studio:draft-key:v1";
    const carried = "od.shell.v1.auth.studio-home-carry";
    await page.goto(mergedHost);
    if (scenario === "pending intent")
      await storeValues(page, "session", { [draftKeys.pendingKey]: "keep" });
    if (scenario === "expired carry")
      await storeValues(page, "session", {
        [carried]: JSON.stringify({ time: 1, home: "expired" }),
      });
    if (scenario === "opted out")
      await storeValues(page, "local", { om_od_silent_signin_opt_out: "1" });
    if (scenario === "newer draft")
      await storeValues(page, "session", { [draftKeys.guestKey]: "newer" });
    await page.getByRole("link", { name: "Recover" }).click();
    if (["matched", "guest", "legacy only", "expired carry"].includes(scenario)) {
      await expect(page).toHaveURL(mergedHost + "/studio/");
      const [guest, home, secret] = await storedValues(page, "session", [
        draftKeys.guestKey,
        carried,
        marker,
      ]);
      expect(secret).toBeNull();
      expect(JSON.parse((scoped ? home : guest) ?? "null")[scoped ? "home" : "text"] === text).toBe(
        true,
      );
      if (scoped)
        expect((await storedValues(page, "local", [draftKeys.productsKey]))[0]).toContain(
          '"scope":"alice:ws"',
        );
      else expect(guest).not.toContain("autoResume");
    } else {
      const back = page.getByRole("link", { name: "Return to the original site" });
      await expect(back).toBeVisible();
      await expect(back).toHaveAttribute("href", legacyHost + "/");
      if (
        ["changed", "tampered", "guest switched", "products over limit", "attachment"].includes(
          scenario,
        )
      )
        expect(await storedValues(page, "session", [marker, carried, draftKeys.guestKey])).toEqual([
          null,
          null,
          null,
        ]);
      if (scenario === "attachment")
        await page.screenshot({ path: info.outputPath("carry-fallback.png") });
    }
    expect(recovered).toBe(scenario === "legacy only");
    if (scenario === "newer draft")
      expect(await storedValues(page, "session", [draftKeys.guestKey])).toEqual(["newer"]);
    if (scenario === "pending intent") {
      expect(await storedValues(page, "session", [carried, draftKeys.pendingKey])).toEqual([
        null,
        "keep",
      ]);
      expect(await storedValues(page, "local", [draftKeys.productsKey])).toEqual([null]);
    }
    if (scenario === "products over limit")
      expect(await storedValues(page, "local", [draftKeys.productsKey])).toEqual([null]);
    expect(requests).not.toContain("/auth/legacy-handoff");
    await page.goto(legacyHost);
    const [original] = await storedValues(page, scoped ? "local" : "session", [
      scoped ? draftKeys.homeKey : draftKeys.guestKey,
    ]);
    expect(original?.includes(text)).toBe(true);
  });
}
