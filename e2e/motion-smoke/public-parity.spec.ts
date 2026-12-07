import { devices, expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import labels from "../../registry/shell-locales.json" with { type: "json" };
import { motionSmoke, publicParity } from "../env.ts";

const production = "https://apps.open-design.ai";
const nav = ".om-creative-navigation";
const shellLanguage = "#od-settings-language";
const morePanel = ".om-nav-more-panel";
const megaPanel = ".om-creative-mega";
const desktopGuide = ".om-mobile-editor-guide";
const projectDrawer = ".motion-sidebar-drawer";
const projectDock = ".om-project-navigation";

test.skip(!publicParity || !motionSmoke.baseURL, "Set OD_PUBLIC_PARITY=1 and OD_SMOKE_BASE_URL");
test.describe.configure({ mode: "parallel" });

const desktop = devices["Desktop Chrome"];
const phone = devices["iPhone 13"];
const tablet = devices["iPad (gen 7) landscape"];
const standardSizes = [390, 768, 1024, 1440, 2000];

async function guestPage(
  browser: Browser,
  origin: string,
  {
    width = 1440,
    height = 900,
    mobile = false,
    landscape = false,
    savedLocale = undefined as string | undefined,
  } = {},
) {
  const { userAgent, isMobile, hasTouch } = landscape ? tablet : mobile ? phone : desktop;
  const page = await browser.newPage({
    baseURL: origin,
    locale: "en-US",
    viewport: { width, height },
    userAgent,
    isMobile,
    hasTouch,
    serviceWorkers: "block",
    ...(savedLocale && {
      storageState: {
        cookies: [],
        origins: [
          {
            origin: new URL(origin).origin,
            localStorage: [{ name: "motion.studio.locale", value: savedLocale }],
          },
        ],
      },
    }),
  });
  const context = page.context();
  await context.route("**/*", (route) => {
    const request = route.request();
    const { hostname, pathname } = new URL(request.url());
    const login = request.isNavigationRequest() && /^\/(?:auth|oauth|api\/auth)\//.test(pathname);
    const telemetry = /analytics|telemetry|cloudflareinsights|posthog|sentry/i.test(hostname);
    return request.method() === "GET" && !login && !telemetry ? route.continue() : route.abort();
  });
  await context.routeWebSocket("**/*", (socket) => socket.close());
  await context.addCookies([{ name: "od_bf_magi2_modal_seen", value: "1", url: origin }]);
  return page;
}

async function open(page: Page, path: string) {
  const response = await page.goto(path, { waitUntil: "domcontentloaded" });
  expect(response?.ok(), path).toBe(true);
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, timeout: 15_000 });
  await info.attach(name, { path, contentType: "image/png" });
}

async function editorHeading(page: Page, path: string) {
  await open(page, path);
  const heading = page.locator(".om-application h1:visible").first();
  await expect(heading).toBeVisible({ timeout: 35_000 });
  return heading.innerText();
}

for (const [locale, label] of Object.entries(labels)) {
  test(`language ${locale} persists across Motion and shell routes`, async ({
    browser,
    baseURL,
  }, info) => {
    if (!baseURL) throw new Error("Missing lane origin");
    const legacy = await guestPage(browser, production);
    const mounted = await guestPage(browser, baseURL);
    try {
      await open(legacy, "/settings/general");
      const menu = legacy.locator('button[aria-label="Language"]');
      await menu.click({ timeout: 35_000 });
      await expect(legacy.getByRole("option")).toHaveText(Object.values(labels));
      await legacy.getByRole("option", { name: label, exact: true }).click();
      await expect(legacy.locator("html")).toHaveAttribute("lang", locale, { timeout: 35_000 });
      await legacy.reload({ waitUntil: "domcontentloaded" });
      await expect(legacy.locator("html")).toHaveAttribute("lang", locale, { timeout: 35_000 });
      await screenshot(legacy, info, "production-settings");
      const legacyHeading = await editorHeading(legacy, "/editor");
      await screenshot(legacy, info, "production-recovery");

      await open(mounted, "/settings/appearance");
      const select = mounted.locator(shellLanguage);
      await expect(select.locator("option")).toHaveText(Object.values(labels));
      await select.selectOption(locale);
      const html = mounted.locator("html");
      await expect(html).toHaveAttribute("lang", locale);
      await expect(html).toHaveCSS("direction", "ltr");
      await mounted.reload({ waitUntil: "domcontentloaded" });
      await expect(select).toHaveValue(locale);
      await screenshot(mounted, info, "lane-settings");

      const heading = await editorHeading(mounted, "/motion/editor");
      await expect(html).toHaveAttribute("lang", locale);
      await expect(mounted.locator('.om-root[data-od-product="motion"]')).toHaveAttribute(
        "lang",
        locale,
      );
      await screenshot(mounted, info, "lane-recovery");
      expect.soft(heading, "guest editor recovery copy").toBe(legacyHeading);
      await mounted.goBack({ waitUntil: "domcontentloaded" });
      await expect(select).toHaveValue(locale);
      await expect(html).toHaveAttribute("lang", locale);
    } finally {
      await legacy.context().close();
      await mounted.context().close();
    }
  });
}

async function inspectLayout(
  page: Page,
  prefix: string,
  info: TestInfo,
  target: string,
  touch: boolean,
) {
  await open(page, `${prefix}/explore`);
  const navigation = page.locator(nav).first();
  await expect(navigation).toBeVisible({ timeout: 35_000 });
  const more = navigation.getByRole("button", { name: "More Studio", exact: true });
  await expect(more).toBeVisible();
  const items = navigation.locator("[data-nav-slot]:not([inert])");
  const baseline = await items.allTextContents();
  await screenshot(page, info, `${target}-navigation`);
  if (touch) await more.tap();
  else await more.hover();
  const overflow = page.locator(morePanel);
  await expect(overflow).toBeVisible();
  await screenshot(page, info, `${target}-overflow`);
  await page.keyboard.press("Escape");
  await expect(overflow).toBeHidden();
  const scene = navigation
    .locator('[data-nav-slot]:not([inert]) button[aria-label$=" · Scenes"]')
    .first();
  await scene.press("Enter");
  const mega = page.locator(megaPanel).first();
  await expect(mega).toBeVisible();
  await screenshot(page, info, `${target}-mega`);

  const heading = await editorHeading(page, `${prefix}/editor`);
  const drawer = page.locator(projectDrawer);
  const dock = page.locator(projectDock);
  const toggle = page.locator(".motion-workspace-menu").first();
  if (await toggle.isVisible()) {
    await toggle.click();
    await screenshot(page, info, `${target}-project-drawer`);
  }
  await screenshot(page, info, `${target}-editor`);
  return {
    baseline,
    desktopGuide: await page.locator(desktopGuide).isVisible(),
    drawer: await drawer.isVisible(),
    dock: await dock.isVisible(),
    heading,
    width: await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    })),
  };
}

for (const locale of ["zh-CN", "ja", "de"]) {
  test(`settings text at 125% and 200% in ${locale}`, async ({ browser, baseURL }, info) => {
    if (!baseURL) throw new Error("Missing lane origin");
    const options = { width: 360, mobile: true, savedLocale: locale };
    const legacy = await guestPage(browser, production, options);
    const mounted = await guestPage(browser, baseURL, options);
    try {
      for (const [page, target, path] of [
        [legacy, "production", "/settings/general"],
        [mounted, "lane", "/settings/appearance"],
      ] as const) {
        const devtools = await page.context().newCDPSession(page);
        await open(page, path);
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        const input = target === "lane" ? shellLanguage : ".om-preference-control button";
        await expect(page.locator(input).first()).toBeVisible({ timeout: 35_000 });
        for (const scale of [1.25, 2]) {
          await devtools.send("Emulation.setEmulatedOSTextScale", { scale });
          const metrics = await page.evaluate((selector) => {
            const control = document.querySelector(selector);
            const label = control?.closest(".om-preference-row, .od-settings__field");
            return {
              width: innerWidth,
              pageWidth: document.documentElement.scrollWidth,
              fontSize: control && getComputedStyle(control).fontSize,
              label: label instanceof HTMLElement ? label.innerText : null,
              clipped: label instanceof HTMLElement && label.scrollWidth > label.clientWidth,
            };
          }, input);
          await info.attach(`${target}-${scale}-metrics`, {
            body: JSON.stringify(metrics, null, 2),
            contentType: "application/json",
          });
          await screenshot(page, info, `${target}-${scale}-settings`);
          expect.soft(metrics.clipped, `${target} at ${scale}× text size`).toBe(false);
        }
      }
    } finally {
      await legacy.context().close();
      await mounted.context().close();
    }
  });
}

for (const width of [...standardSizes, 360, 1180]) {
  const landscape = width === 1180;
  const mobile = width < 640;
  test(`responsive public navigation at ${width}px`, async ({ browser, baseURL }, info) => {
    if (!baseURL) throw new Error("Missing lane origin");
    const options = { width, height: landscape ? 820 : 900, mobile, landscape };
    const legacy = await guestPage(browser, production, options);
    const mounted = await guestPage(browser, baseURL, options);
    try {
      const first = await inspectLayout(legacy, "", info, "production", mobile || landscape);
      const second = await inspectLayout(mounted, "/motion", info, "lane", mobile || landscape);
      await info.attach("layout", {
        body: JSON.stringify({ production: first, lane: second }, null, 2),
        contentType: "application/json",
      });
      expect.soft(second.desktopGuide, "narrow phone editor guide").toBe(first.desktopGuide);
      expect.soft(second.drawer, "guest editor drawer").toBe(first.drawer);
      expect.soft(second.width.document, "horizontal page overflow").toBeLessThanOrEqual(width);
    } finally {
      await legacy.context().close();
      await mounted.context().close();
    }
  });
}
