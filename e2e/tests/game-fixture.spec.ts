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
    home: "/game/app",
  });
  expect(await (await request.get(`${productApiPrefix("game")}/healthz`)).json()).toEqual({
    ok: true,
    fixture: true,
  });
  const fixture = page.getByTestId("game-test-fixture");
  for (const [from, to] of [
    ["/", "/game/app"],
    ["/?utm_source=fixture#landing", "/game/app?utm_source=fixture#landing"],
    ["/game/app/editor/fixture-id", "/game/app/editor/fixture-id"],
  ] as const) {
    expect((await page.goto(from))?.status()).toBe(200);
    await expect(page).toHaveURL(new URL(to, baseURL).href);
    await expect(fixture).toBeVisible();
    await expect(fixture).toContainText("Mount: /game/app");
    await expect(fixture).toContainText("Product: game");
    await expect(fixture).toContainText("Shell session: unavailable");
    await expect(fixture).toContainText("Tracking capability: available");
  }
  await fixture.getByRole("button", { name: "Continue with Motion" }).click();
  await expect(page).toHaveURL(new URL("/motion/explore", baseURL).href);
  await expect(fixture).toHaveCount(0);
  for (const [from, to] of [
    ["/game/old-id?source=bookmark#play", "/motion/studios/game/old-id?source=bookmark#play"],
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
  const navigation = await page.goto("/game/app");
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
