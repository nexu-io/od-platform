import { expect, test } from "@playwright/test";
import { consoleLog } from "./helpers.ts";

// The shell built with no products, behind the repository's registry (no product enabled).
test("the shell starts with an empty registry", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await expect(page).toHaveTitle("OpenDesign");
  await expect(page.getByRole("navigation", { name: "Products" }).locator("section")).toHaveCount(
    0,
  );
  // home is /motion/explore, but Motion is not enabled: no redirect into it.
  expect(new URL(page.url()).pathname).toBe("/");
  await page.goto("/motion/explore");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await page.goto("/editor/p_1");
  await expect(page.getByTestId("not-found")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the gateway serves a 404 document, its assets and reserved paths", async ({
  page,
  request,
}) => {
  const ready = await request.get("/readyz");
  expect(ready.status()).toBe(200);
  expect(await ready.json()).toEqual({ ok: true });

  const navigation = await page.goto("/motion/explore?from=deep-link");
  expect(navigation?.status()).toBe(404);
  expect(navigation?.headers()["cache-control"]).toBe("no-store");
  const documentHeaders = {
    "content-security-policy-report-only":
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; frame-src 'self' blob: https://accounts.google.com/gsi/ https://preview.open-design.ai https://play.open-design.app; connect-src 'self' https://accounts.google.com/gsi/ http://127.0.0.1:* http://localhost:* https: wss: https://preview.open-design.ai; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; font-src 'self' data: https:; worker-src 'self' blob:; base-uri 'self'; form-action 'self'",
    "permissions-policy": 'identity-credentials-get=(self "https://accounts.google.com")',
    "cross-origin-opener-policy": "same-origin-allow-popups",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
  };
  expect(navigation?.headers()).toMatchObject(documentHeaders);
  expect(navigation?.headers()["origin-agent-cluster"]).toBeUndefined();
  await expect(page.getByTestId("not-found")).toBeVisible();

  const script = await page.locator('script[type="module"][src]').getAttribute("src");
  expect(script).toMatch(/^\/assets\//);
  const asset = await request.get(script!);
  expect(asset.status()).toBe(200);
  expect(asset.headers()).toMatchObject({
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
  });

  const headers = { accept: "text/html" };
  const registry = await request.get("/__od/registry", { headers });
  expect(await registry.json()).toMatchObject({ products: [] });
  const mcp = await request.get("/mcp", { headers });
  expect(mcp.status()).toBe(404);
  expect(await mcp.json()).toEqual({ error: "product_disabled", product: "motion" });
  for (const response of [asset, registry, mcp]) {
    const responseHeaders = Object.keys(response.headers());
    expect(
      responseHeaders.filter((name) => name in documentHeaders),
      response.url(),
    ).toEqual(response === asset ? ["x-content-type-options"] : []);
  }
  for (const method of ["GET", "HEAD"]) {
    const missing = await request.fetch("/assets/missing-12345678.js", { method, headers });
    expect(missing.status()).toBe(404);
    expect(missing.headers()["cache-control"]).toBe("no-store");
  }
  const wildcard = { accept: "*/*" };
  const document = await request.get("/motion/explore", { headers: wildcard });
  expect(document.status()).toBe(404);
  expect(document.headers()["content-type"]).toMatch(/^text\/html/);
  expect(document.headers()["cache-control"]).toBe("no-store");
  const head = await request.head("/motion/explore", { headers: wildcard });
  expect(head.status()).toBe(404);
  expect(head.headers()["content-type"]).toMatch(/^text\/html/);
  expect(await head.text()).toBe("");
  expect((await request.get("/motion/missing.js", { headers: wildcard })).status()).toBe(404);
});

test("a production build says nothing about a back or forward it cannot place", async ({
  page,
}) => {
  // No diagnostics and no warning yet (contract §1.2); B2b reports it through tracking@1.
  const log = consoleLog(page);
  await page.goto("/");
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await page.evaluate(() => history.pushState(null, "", "/plain"));
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/plain$/);
  expect(await page.evaluate(() => "odShellDiagnostics" in window)).toBe(false);
  expect(log.filter((line) => line.includes("[od-shell]"))).toEqual([]);
});

test("unchecked traversal needs no product tracking table and does not reload the document", async ({
  page,
}) => {
  let documents = 0;
  let schemaRequests = 0;
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents += 1;
  });
  await page.route(/\/assets\/[^/]+\.jsonl$/, (route) => {
    schemaRequests += 1;
    return route.fulfill({ status: 404 });
  });
  await page.goto("/");
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await page.evaluate(() => history.pushState(null, "", "/plain"));
  await page.goBack();
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(schemaRequests).toBe(0);
  expect(documents).toBe(1);
});

test("preload failure after an automatic reload is visible and does not reload again", async ({
  page,
}) => {
  let documents = 0;
  let missing = 0;
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents += 1;
  });
  await page.route(/\/assets\/en-[\w-]+\.js$/, (route) => {
    missing += 1;
    return route.fulfill({ status: 404, headers: { "Cache-Control": "max-age=14400" } });
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.getByTestId("empty-registry")).toBeVisible();
  await expect(page.getByRole("alert").getByRole("button", { name: "Refresh" })).toBeVisible();
  expect(documents).toBe(2);
  expect(missing).toBeGreaterThanOrEqual(2);
  expect(missing).toBeLessThanOrEqual(4);
});

test.describe("registry language fallback", () => {
  test.use({ locale: "pl-PL" });

  test("uses the pilot default when the browser language is unsupported", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByTestId("empty-registry")).toHaveText("此环境中没有启用的产品。");
    const registry = await page.request.get("/__od/registry");
    expect(await registry.json()).toMatchObject({ defaultLocale: "zh-CN" });
  });
});

test.describe("settings with an empty registry", () => {
  test.use({ locale: "en-US" });

  for (const [section, message] of [
    ["account", "Account is unavailable."],
    ["subscription", "Billing is unavailable."],
  ] as const) {
    test(`${section} settings show an unavailable message`, async ({ page }) => {
      await page.goto(`/settings/${section}`);
      await expect(page.getByRole("main").getByRole("status")).toHaveText(message);
    });
  }

  test("uses light theme labels in nine locales", async ({ page }) => {
    await page.goto("/settings/appearance");
    const language = page.locator("#od-settings-language");
    const light = page.locator('#od-settings-theme option[value="light"]');
    for (const [locale, label] of [
      ["de", "Hell"],
      ["es", "Claro"],
      ["fr", "Clair"],
      ["it", "Chiaro"],
      ["ja", "ライト"],
      ["ko", "밝음"],
      ["pt-BR", "Claro"],
      ["ru", "Светлая"],
      ["tr", "Açık"],
    ] as const) {
      await language.selectOption(locale);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect.soft(light, locale).toHaveText(label, { timeout: 2_000 });
    }
  });
});
