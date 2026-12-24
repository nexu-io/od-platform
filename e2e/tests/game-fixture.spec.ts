import { shellCsp } from "../../apps/gateway/src/shell-csp.ts";
import motionCsp from "../../registry/motion-csp.json" with { type: "json" };
import { readFile } from "node:fs/promises";
import { renderDocument } from "../../apps/gateway/src/document-startup.ts";
import { separateGame } from "../../apps/gateway/src/ogsd.ts";
import { GAME_FIXTURE_MODULE } from "../../registry/game-fixture.ts";
import {
  ogsdBase,
  ogsdOrigin,
  overlayOrigin,
  ogsdDual,
  gameBillingPath,
  ogsdApi,
} from "../../registry/ogsd-game.ts";
import { productionGameShell, productionOrigin } from "../../registry/production-site.ts";
import { motionMount } from "../../registry/shell-mount.ts";
import { compileRedirects } from "../../registry/shell-routes.ts";
import { productBasePath, productApiPrefix } from "@opendesignai/contracts";
import { expect, test } from "@playwright/test";
import { storedValues, storeValues } from "./helpers.ts";

test("mounts the Game Test fixture at the canonical route and keeps Motion bookmarks", async ({
  page,
  request,
  baseURL,
}) => {
  const registry = await request.get("/__od/registry");
  expect(await registry.json()).toMatchObject({
    products: [{ name: "motion" }, { name: "game", features: { platformGameFixture: true } }],
    home: "/studios/game",
  });
  expect(await (await request.get(`${productApiPrefix("game")}/healthz`)).json()).toEqual({
    ok: true,
    fixture: true,
  });
  const fixture = page.getByTestId("game-test-fixture");
  for (const [from, to] of [
    ["/", "/studios/game"],
    ["/game", "/studios/game"],
    ["/game/app", "/studios/game"],
    [
      "/?page=game&id=X&tab=a&tab=b&next=%2F#play",
      "/studios/game?game=X&tab=a&tab=b&next=%2F#play",
    ],
    ["/game/app/editor/fixture-id", "/studios/game/editor/fixture-id"],
    ["/studios/game/app/explore", "/studios/game/explore"],
    ["/?utm_source=fixture#landing", "/studios/game?utm_source=fixture#landing"],
    ["/studios/game/editor/fixture-id", "/studios/game/editor/fixture-id"],
  ] as const) {
    expect((await page.goto(from))?.status()).toBe(200);
    await expect(page).toHaveURL(new URL(to, baseURL).href);
    await expect(fixture).toBeVisible();
    await expect(fixture).toContainText("Mount: /studios/game");
    await expect(fixture).toContainText("Product: game");
    await expect(fixture).toContainText("Shell session: unavailable");
    await expect(fixture).toContainText("Tracking capability: available");
  }
  await fixture.getByRole("button", { name: "Continue with Motion" }).click();
  await expect(page).toHaveURL(new URL("/motion/explore", baseURL).href);
  await expect(fixture).toHaveCount(0);
  for (const [from, to] of [
    ["/game/old-id?source=bookmark#play", "/motion/studios/game/old-id?source=bookmark#play"],
    ["/studios/game/shorts", "/motion/studios/game/shorts"],
    ["/studios/game/arcade/level", "/motion/studios/game/arcade/level"],
    ["/motion/studios/game/old-id", "/motion/studios/game/old-id"],
    ["/?project=old-id#project/old-id", "/motion/?project=old-id#project/old-id"],
  ] as const) {
    await page.goto(from);
    await expect(page).toHaveURL(new URL(to, baseURL).href);
    await expect(fixture).toHaveCount(0);
    await expect(page.getByTestId("product-notice")).toHaveAttribute(
      "data-od-notice",
      "unavailable",
    );
  }
});

test("the shell reports an untrusted inline script without blocking it", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      if (event.blockedURI === "inline") {
        const root = document.documentElement;
        root.dataset.inlineViolation = `${event.disposition}:${event.effectiveDirective}`;
      }
    });
  });
  const navigation = await page.goto("/studios/game");
  await expect(page.getByTestId("game-test-fixture")).toBeVisible();
  const headers = navigation!.headers();
  const policy = headers["content-security-policy-report-only"];
  expect(headers["content-security-policy"]).toBeUndefined();
  expect(policy).toContain("style-src-attr 'none'");
  expect(policy).not.toMatch(/unsafe-|report-uri|report-to/u);
  const nonces = await page
    .locator("#od-initial-theme, style[data-od-host]")
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).nonce));
  expect(nonces).toHaveLength(2);
  expect(nonces[0]).toBeTruthy();
  expect(nonces[0]).toBe(nonces[1]);
  expect(policy).toContain(`'nonce-${nonces[0]}'`);
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-od-boot-locale", /.+/u);
  expect(await root.getAttribute("data-inline-violation")).toBeNull();
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.nonce = "incorrect";
    script.textContent = 'document.documentElement.dataset.probe = "ran"';
    document.head.append(script);
  });
  await expect(root).toHaveAttribute("data-probe", "ran");
  await expect(root).toHaveAttribute("data-inline-violation", "report:script-src-elem");
  await root.evaluate((element) => element.setAttribute("style", "--probe: visible"));
  await expect(root).toHaveAttribute("data-inline-violation", "report:style-src-attr");
  await page.reload();
  await expect(page.getByTestId("game-test-fixture")).toBeVisible();
  expect(
    await page.locator("#od-initial-theme").evaluate((node) => (node as HTMLElement).nonce),
  ).not.toBe(nonces[0]);
});

test("opens cached five-minute redirect targets without a reverse redirect or extra history entry", async ({
  page,
  baseURL,
  context,
}) => {
  const query = "?tab=a&tab=b&next=%2F#play";
  await page.route("**/game/app/editor/old?*", (route) =>
    route.fulfill({
      status: 301,
      headers: {
        location: "/studios/game/app/editor/old?tab=a&tab=b&next=%2F",
        "cache-control": "public, max-age=300",
      },
    }),
  );
  const canonical = new URL("/studios/game/editor/old" + query, baseURL).href;
  const fixture = page.getByTestId("game-test-fixture");
  await page.goto("/motion/explore");
  const response = await page.goto("/game/app/editor/old" + query);
  expect(response?.status()).toBe(200);
  expect((await response?.request().redirectedFrom()?.response())?.status()).toBe(301);
  await expect(page).toHaveURL(canonical);
  await expect(fixture).toHaveCount(1);
  await page.reload();
  await expect(fixture).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new URL("/motion/explore", baseURL).href);
  await page.goForward();
  await expect(page).toHaveURL(canonical);
  await expect(fixture).toBeVisible();
  const tab = await context.newPage();
  await tab.goto("/studios/game/play/saved" + query);
  await expect(tab.getByTestId("game-test-fixture")).toBeVisible();
  await expect(tab).toHaveURL(new URL("/studios/game/play/saved" + query, baseURL).href);
});

test("header Pricing keeps the mounted Game editor and chat deep link in the original tab", async ({
  page,
  context,
  baseURL,
}) => {
  await context.route("https://pricing.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Pricing</title>" }),
  );
  const path = "/studios/game/editor/fixture-id?chat=thread#message";
  await page.goto(path);
  const fixture = page.getByTestId("game-test-fixture");
  await expect(fixture).toBeVisible();
  await fixture.evaluate((element) => element.setAttribute("data-mount", "original"));
  const link = page.getByRole("link", { name: "Pricing", exact: true });
  await expect(link).toHaveAttribute("target", "_blank");
  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await expect(tab).toHaveTitle("Pricing");
  const url = new URL(tab.url());
  expect(url.searchParams.get("od_origin")).toBe("opengame");
  expect(url.searchParams.has("chat")).toBe(false);
  await tab.close();
  await expect(page).toHaveURL(new URL(path, baseURL).href);
  await expect(fixture).toHaveAttribute("data-mount", "original");
});

async function gameDocument(origin: string, prefix: string) {
  const registry = separateGame(
    { products: [{ name: "game", features: { platformGameFixture: true } }] },
    { shellAssetPrefix: prefix, testOverlay: origin === overlayOrigin },
  );
  return renderDocument(
    await readFile(new URL("../../apps/shell/dist/index.html", import.meta.url), "utf8"),
    registry,
    new URL(ogsdBase, origin),
    compileRedirects({ sections: [] }, () => true, productBasePath),
    undefined,
  );
}

for (const [origin, prefix] of [
  [ogsdOrigin, motionMount.shellAssetPrefix],
  [overlayOrigin, motionMount.shellAssetPrefix],
  [overlayOrigin, productionGameShell],
  [productionOrigin, productionGameShell],
] as const) {
  test(`mounted Game follows standalone Motion locale changes and reloads under ${origin}${prefix}`, async ({
    context,
    page,
    request,
  }) => {
    await context.setOffline(true);
    const document = await gameDocument(origin, prefix);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (path === ogsdBase)
        return route.fulfill({ contentType: "text/html", body: document!.html });
      if (path === "/settings")
        return route.fulfill({ contentType: "text/html", body: "<title>Motion</title>" });
      if (path === GAME_FIXTURE_MODULE) return route.fulfill({ response: await request.get(path) });
      if (path.startsWith(prefix + "/assets/"))
        return route.fulfill({ response: await request.get(path.slice(prefix.length)) });
      return route.fulfill({ json: { authenticated: false } });
    });
    const game = page.getByTestId("game-test-fixture");
    const html = page.locator("html");
    await page.goto(origin + "/settings");
    await storeValues(page, "local", { "motion.studio.locale": "zh-CN" });
    await storeValues(page, "local", { "motion.studio.locale": "en" });
    await page.goto(origin + ogsdBase);
    await expect(game).toHaveAttribute("lang", "en");
    await page.goto(origin + "/settings");
    await storeValues(page, "local", { "motion.studio.locale": "zh-CN" });
    await page.goto(origin + ogsdBase);
    await expect(html).toHaveAttribute("data-od-boot-locale", "zh-CN");
    await expect(game).toHaveAttribute("lang", "zh-CN");
    expect(await storedValues(page, "local", ["od.shell.v1.locale"])).toEqual(["zh-CN"]);
    await page.reload();
    await expect(game).toHaveAttribute("lang", "zh-CN");
    await expect(html).toHaveAttribute("lang", "zh-CN");
    const other = await context.newPage();
    await other.goto(origin + "/settings");
    await storeValues(other, "local", { "motion.studio.locale": "en" });
    await expect(html).toHaveAttribute("lang", "en");
    await context.unrouteAll({ behavior: "wait" });
  });
}

for (const [action, entry, blocked] of [
  ["Pricing", "direct", false],
  ["Pricing", "direct", true],
  ["Pricing", "via link", true],
  ["Pricing", "reload", true],
  ["Top up credits", "direct", true],
  ["Top up credits", "via link", true],
  ["Top up credits", "reload", true],
] as const) {
  test(`mounted Game opens ${action} from ${entry} with popups ${blocked ? "blocked" : "allowed"}`, async ({
    context,
    page,
    request,
  }, info) => {
    const pricing = "/settings/subscription";
    const reads: string[] = [];
    await context.setOffline(true);
    await context.route("**/*", async (route) => {
      const { origin, pathname, search } = new URL(route.request().url());
      if (origin !== ogsdOrigin) return route.abort();
      if (pathname === "/motion")
        return route.fulfill({ contentType: "text/html", body: `<a href="${ogsdBase}">Game</a>` });
      if (pathname === ogsdBase) {
        const html = await (
          await request.get(ogsdBase, { headers: { accept: "text/html" } })
        ).text();
        const registry = {
          ogsdGame: true,
          products: [{ name: "game", features: { platformGameFixture: true } }],
          shellAssetPrefix: "/motion/_shell",
          services: { product: ogsdApi, auth: "/auth" },
          links: { pricing, billingConsole: pricing },
        };
        return route.fulfill({
          contentType: "text/html",
          ...(blocked && {
            headers: { "Content-Security-Policy": "sandbox allow-same-origin allow-scripts" },
          }),
          body: html.replace(/(id="od-public-registry">)[^<]+/u, "$1" + JSON.stringify(registry)),
        });
      }
      if (pathname === ogsdApi + "/account/summary")
        return route.fulfill({
          json: {
            authenticated: true,
            user: { id: "user", displayName: "Alex" },
            activeWorkspace: { id: "team", name: "Studio", role: "owner" },
          },
        });
      if (pathname === ogsdDual + gameBillingPath) {
        const headers = route.request().headers();
        if (headers["x-od-game-user"] !== "user" || headers["x-od-game-workspace"] !== "team")
          return route.fulfill({ status: 403 });
        reads.push(search);
        return route.fulfill({
          json: {
            billing: { plan: "free", balanceUsd: "12.50" },
            upgradeHandoffEnabled: true,
          },
        });
      }
      if (pathname === pricing)
        return route.fulfill({ contentType: "text/html", body: "Subscription" });
      if (pathname.startsWith("/assets/") || pathname.startsWith("/__od/game-fixture/"))
        return route.fulfill({ response: await request.get(pathname) });
      return route.abort();
    });
    if (entry === "via link") {
      await page.goto(ogsdOrigin + "/motion");
      await page.getByRole("link", { name: "Game" }).click();
    } else await page.goto(ogsdOrigin + ogsdBase);
    const fixture = page.getByTestId("game-test-fixture");
    await expect(fixture).toBeVisible();
    if (entry === "reload") {
      await page.reload();
      await expect(fixture).toBeVisible();
    }
    const header = page.locator(".od-frame__header");
    await expect(header).toContainText("Alex");
    await expect(header).toContainText("Free plan");
    await expect(header).toContainText("$12.50");
    await header.screenshot({ path: info.outputPath("game-header.png") });
    const button = (action === "Pricing" ? header : fixture).getByRole("button", { name: action });
    if (!blocked) {
      const [tab] = await Promise.all([context.waitForEvent("page"), button.click()]);
      await expect(tab.locator("body")).toHaveText("Subscription");
      expect(new URL(tab.url()).pathname).toBe(pricing);
      await expect(page).toHaveURL(ogsdOrigin + ogsdBase);
      expect(reads).toContain("?refresh=true");
      await tab.close();
      return;
    }
    await button.click();
    await expect(page).toHaveURL(ogsdOrigin + pricing);
    await expect(page.locator("body")).toHaveText("Subscription");
    expect(reads).toContain("?refresh=true");
    expect(context.pages()).toHaveLength(1);
  });
}

for (const flow of ["silent", "popup", "isolated popup"] as const) {
  test(`mounted Game signs in via ${flow} without replacing the guest document`, async ({
    context,
    page,
    request,
  }) => {
    await context.setOffline(true);
    const document = await gameDocument(productionOrigin, productionGameShell);
    let signedIn = false;
    let attempts = 0;
    let documents = 0;
    let popups = 0;
    let attemptId: string | null = null;
    const isolated = flow === "isolated popup";
    if (isolated) await page.clock.install();
    await context.route("**/*", async (route) => {
      const { origin, pathname, searchParams } = new URL(route.request().url());
      if (isolated && origin === "https://identity.invalid")
        return route.fulfill({
          headers: { "Cross-Origin-Opener-Policy": "same-origin" },
          contentType: "text/html",
          body: "<title>Isolated login</title>",
        });
      if (origin !== productionOrigin) return route.abort();
      if (isolated && pathname === "/auth/callback") {
        signedIn = true;
        return route.fulfill({ contentType: "text/html", body: "<title>Callback</title>" });
      }
      if (pathname === ogsdBase) {
        documents++;
        return route.fulfill({ contentType: "text/html", body: document!.html });
      }
      if (pathname.startsWith(productionGameShell + "/assets/"))
        return route.fulfill({
          response: await request.get(pathname.slice(productionGameShell.length)),
        });
      if (pathname === GAME_FIXTURE_MODULE)
        return route.fulfill({
          contentType: "text/javascript",
          body: `export function mount(el, { bridge }) {
            const button = document.createElement("button");
            button.dataset.testid = "guest-action";
            bridge.invoke("session@1", "getAccount").then(({ data }) => button.textContent = data.state);
            button.onclick = async () => {
              const result = await bridge.invoke("chrome@1", "requestSignIn", { popup: true });
              if (result.ok && result.data.started)
                button.textContent = (await bridge.invoke("session@1", "getAccount")).data.state;
            };
            el.append(button);
            return { unmount() { button.remove(); } };
          }`,
        });
      if (pathname === ogsdApi + "/account/summary")
        return signedIn
          ? route.fulfill({
              json: {
                authenticated: true,
                user: { id: "user" },
                activeWorkspace: { id: "team", name: "Studio", role: "owner" },
              },
            })
          : route.fulfill({ status: 401, json: {} });
      if (pathname === "/auth/login" && searchParams.get("prompt") === "none") {
        attempts++;
        expect(route.request().frame()).not.toBe(page.mainFrame());
        expect(searchParams.get("hook_id")).toBe("silent_sync");
        expect(searchParams.get("returnTo")).toBe("/auth/silent-complete");
        signedIn = flow === "silent";
        return route.fulfill({ status: 302, headers: { location: "/auth/silent-complete" } });
      }
      if (pathname === "/auth/silent-complete")
        return route.fulfill({ contentType: "text/html", body: "Done" });
      if (pathname === "/auth/login" && searchParams.get("popup") === "1") {
        popups++;
        if (isolated) {
          attemptId = searchParams.get("popup_id");
          return route.fulfill({
            contentType: "text/html",
            body: '<script>location.replace("https://identity.invalid/")</script>',
          });
        }
        signedIn = true;
        return route.fulfill({
          contentType: "text/html",
          body: `<script>
          const attemptId = new URL(location.href).searchParams.get("popup_id");
          opener.postMessage({type:"om:auth-popup-result", attemptId, ts:Date.now(), status:"success"}, location.origin);
          window.close();
        </script>`,
        });
      }
      return route.abort();
    });
    const url = productionOrigin + ogsdBase;
    await page.goto(url);
    const action = page.getByTestId("guest-action");
    if (flow !== "silent") {
      await expect(action).toHaveText("signed-out");
      const child = isolated && context.waitForEvent("page");
      await action.click();
      if (child) {
        const popup = await child;
        await expect(popup).toHaveTitle("Isolated login");
        expect(await popup.evaluate(() => window.opener === null)).toBe(true);
        await page.bringToFront();
        expect(await page.evaluate(() => window.document.hasFocus())).toBe(true);
        await page.clock.runFor(1200);
        await popup.goto(productionOrigin + "/auth/callback");
        await storeValues(popup, "local", {
          om_auth_popup_signal_v1: JSON.stringify({
            type: "om:auth-popup-result",
            attemptId,
            ts: Date.now(),
            status: "success",
          }),
        });
        await popup.close();
      }
    }
    await expect(action).toHaveText("signed-in");
    await expect(page).toHaveURL(url);
    expect(popups).toBe(flow === "silent" ? 0 : 1);
    expect(documents).toBe(1);
    expect(attempts).toBe(1);
  });
}

test("mounted Motion reports an unknown top-level guide script in the same directory", async ({
  page,
  context,
}) => {
  const url = overlayOrigin + "/motion";
  const unknown = motionCsp.guideFiles + "0".repeat(64);
  const scripts = [
    motionCsp.guideFiles + "5b10e3a479496b83da5c610e6d092af3e12ee0e4df48039019ab78db7448ee8f",
    motionCsp.guideFiles + "0847bd737ad2976330ec3f6e456fbee0512ffa1519e1112f0a069662638b7c39",
    unknown,
  ];
  const policy = shellCsp(false, overlayOrigin).policy;
  await context.setOffline(true);
  await page.route("**/*", (route) => {
    if (route.request().url() === url)
      return route.fulfill({
        headers: { "Content-Security-Policy-Report-Only": policy },
        contentType: "text/html",
        body: "<body></body>",
      });
    return route.fulfill({
      contentType: "text/javascript",
      body: "document.body.dataset.ran = (document.body.dataset.ran || '') + '1'",
    });
  });
  await page.goto(url);
  await page.evaluate(async (sources) => {
    document.addEventListener("securitypolicyviolation", (event) => {
      const item = document.createElement("output");
      item.textContent = [event.disposition, event.effectiveDirective, event.blockedURI].join(" ");
      document.body.append(item);
    });
    for (const src of sources) {
      await new Promise<void>((resolve) => {
        const script = document.createElement("script");
        script.src = src;
        script.addEventListener("load", () => resolve(), { once: true });
        document.head.append(script);
      });
    }
  }, scripts);
  await expect(page.locator("output")).toHaveText(["report script-src-elem " + unknown]);
  await expect(page.locator("body")).toHaveAttribute("data-ran", "111");
});
