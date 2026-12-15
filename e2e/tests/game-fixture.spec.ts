import { productApiPrefix } from "@opendesignai/contracts";
import { expect, test } from "@playwright/test";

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
