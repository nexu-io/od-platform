import {
  devices,
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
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
const recoveryCopy = {
  en: "Sign in to open this project",
  "zh-CN": "登录后打开此项目",
  ja: "サインインしてこのプロジェクトを開く",
  ko: "로그인하여 이 프로젝트 열기",
  de: "Anmelden, um dieses Projekt zu öffnen",
  fr: "Connectez-vous pour ouvrir ce projet",
  ru: "Войдите, чтобы открыть этот проект",
  es: "Inicia sesión para abrir este proyecto",
  "pt-BR": "Entre para abrir este projeto",
  it: "Accedi per aprire questo progetto",
  tr: "Bu projeyi açmak için giriş yapın",
} satisfies Record<keyof typeof labels, string>;

test.skip(!publicParity || !motionSmoke.baseURL, "Set OD_PUBLIC_PARITY=1 and OD_SMOKE_BASE_URL");
test.describe.configure({ mode: "parallel" });

const desktop = devices["Desktop Chrome"];
const phone = devices["iPhone 13"];
const tablet = devices["iPad (gen 7) landscape"];
const navigationWidths = [360, 390, 767, 768, 1024, 1180, 1440, 2000];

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
    storageState: {
      cookies: [],
      origins: savedLocale
        ? [
            {
              origin: new URL(origin).origin,
              localStorage: [{ name: "motion.studio.locale", value: savedLocale }],
            },
          ]
        : [],
    },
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
  const response = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 45_000 });
  expect(response?.ok(), path).toBe(true);
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, timeout: 15_000 });
  await info.attach(name, { path, contentType: "image/png" });
}

async function editorHeading(page: Page, path: string, narrowPhone = false) {
  await open(page, path);
  const editor = narrowPhone
    ? page.locator(desktopGuide)
    : page.getByTestId("project-auth-required");
  const heading = editor.getByRole("heading", { level: 1 });
  await expect(heading).toBeVisible({ timeout: 35_000 });
  return heading;
}

async function visibleActions(panel: Locator) {
  const actions = panel.getByRole("button").or(panel.getByRole("link"));
  await expect(actions.first()).toBeVisible();
  return actions.evaluateAll((elements) =>
    elements.map((element) =>
      (element.getAttribute("aria-label") ?? element.textContent ?? "")
        .trim()
        .replace(/\s+/gu, " "),
    ),
  );
}

for (const locale of Object.keys(recoveryCopy) as (keyof typeof labels)[]) {
  const label = labels[locale];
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
      await expect(legacy.locator(".om-preference-control button").first()).toHaveText(label, {
        timeout: 35_000,
      });
      await screenshot(legacy, info, "production-settings");
      const recovery = await editorHeading(legacy, "/editor");
      await expect(recovery).toHaveText(recoveryCopy[locale], { timeout: 35_000 });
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
      await expect.soft(heading, "guest editor recovery copy").toHaveText(recoveryCopy[locale], {
        timeout: 35_000,
      });
      await screenshot(mounted, info, "lane-recovery");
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
  mobile: boolean,
) {
  await open(page, `${prefix}/explore`);
  const navigation = page.locator(nav).first();
  await expect(navigation).toBeVisible({ timeout: 35_000 });
  const more = navigation.getByRole("button", { name: "More Studio", exact: true });
  await expect(more).toBeVisible();
  const items = navigation.locator("[data-nav-slot]:not([inert])");
  const baseline = await items.allTextContents();
  const exploreWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  await screenshot(page, info, `${target}-navigation`);
  if (touch) await more.tap();
  else await more.hover();
  const overflow = page.locator(morePanel);
  await expect(overflow).toBeVisible();
  const overflowActions = await visibleActions(overflow);
  await screenshot(page, info, `${target}-overflow`);
  await page.keyboard.press("Escape");
  await expect(overflow).toBeHidden();
  const scene = navigation
    .locator('[data-nav-slot]:not([inert]) button[aria-label$=" · Scenes"]')
    .first();
  await scene.press("Enter");
  const mega = page.locator(megaPanel).first();
  await expect(mega).toBeVisible();
  const sceneActions = await visibleActions(mega);
  await screenshot(page, info, `${target}-mega`);

  const heading = await (await editorHeading(page, `${prefix}/editor`, mobile)).innerText();
  const drawer = page.locator(projectDrawer);
  const dock = page.locator(projectDock);
  const dockVisible = await dock.isVisible();
  const toggle = page.locator(".motion-workspace-menu").first();
  if (await toggle.isVisible()) {
    await toggle.click();
    await screenshot(page, info, `${target}-project-drawer`);
  }
  await screenshot(page, info, `${target}-editor`);
  return {
    baseline,
    exploreWidth,
    overflowActions,
    sceneActions,
    desktopGuide: await page.locator(desktopGuide).isVisible(),
    drawer: await drawer.isVisible(),
    dock: dockVisible,
    heading,
    width: await page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    })),
  };
}

function textMetrics(page: Page, input: string) {
  return page.evaluate((selector) => {
    const control = document.querySelector<HTMLElement>(selector);
    const row = control?.closest(".om-preference-row, .od-settings__field");
    if (!control || !row) throw new Error("Language field was not rendered");
    const label = row.querySelector("p, label");
    if (!label) throw new Error("Language label was not rendered");
    const value = control.querySelector<HTMLElement>(".truncate") ?? control;
    const selected =
      control instanceof HTMLSelectElement
        ? (control.selectedOptions[0]?.textContent ?? "")
        : (value.textContent ?? "");
    const style = getComputedStyle(value);
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) throw new Error("Could not measure language text");
    canvas.font = style.font;
    const valueWidth =
      value.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return {
      width: innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      labelFontSize: parseFloat(getComputedStyle(label).fontSize),
      valueFontSize: parseFloat(style.fontSize),
      label: label.textContent,
      selected,
      clipped:
        label.scrollWidth > label.clientWidth || canvas.measureText(selected).width > valueWidth,
    };
  }, input);
}

for (const locale of ["zh-CN", "ja", "de"] as const) {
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
        await expect(page.locator("html")).toHaveAttribute("lang", locale, { timeout: 35_000 });
        const input = target === "lane" ? shellLanguage : ".om-preference-control button";
        await expect(page.locator(input).first()).toBeVisible({ timeout: 35_000 });
        const baseline = await textMetrics(page, input);
        for (const scale of [1.25, 2]) {
          await devtools.send("Emulation.setEmulatedOSTextScale", { scale });
          const metrics = await textMetrics(page, input);
          await info.attach(`${target}-${scale}-metrics`, {
            body: JSON.stringify({ scale, baseline, metrics }, null, 2),
            contentType: "application/json",
          });
          await screenshot(page, info, `${target}-${scale}-settings`);
          const scope = `${target} at ${scale}× text size`;
          expect
            .soft(metrics.labelFontSize / baseline.labelFontSize, `${scope} label scale`)
            .toBeCloseTo(scale, 1);
          expect
            .soft(metrics.valueFontSize / baseline.valueFontSize, `${scope} selected value scale`)
            .toBeCloseTo(scale, 1);
          expect.soft(metrics.selected, `${scope} selected label`).toBe(labels[locale]);
          expect.soft(metrics.clipped, `${scope} clipped label or selected value`).toBe(false);
          expect
            .soft(metrics.pageWidth, `${scope} horizontal page overflow`)
            .toBeLessThanOrEqual(metrics.width);
        }
      }
    } finally {
      await legacy.context().close();
      await mounted.context().close();
    }
  });
}

for (const width of navigationWidths) {
  const landscape = width === 1180;
  const mobile = width < 640;
  test(`responsive public navigation at ${width}px`, async ({ browser, baseURL }, info) => {
    if (!baseURL) throw new Error("Missing lane origin");
    const options = { width, height: landscape ? 820 : 900, mobile, landscape };
    const legacy = await guestPage(browser, production, options);
    const mounted = await guestPage(browser, baseURL, options);
    try {
      const first = await inspectLayout(
        legacy,
        "",
        info,
        "production",
        mobile || landscape,
        mobile,
      );
      const second = await inspectLayout(
        mounted,
        "/motion",
        info,
        "lane",
        mobile || landscape,
        mobile,
      );
      await info.attach("layout", {
        body: JSON.stringify({ production: first, lane: second }, null, 2),
        contentType: "application/json",
      });
      expect.soft(second.desktopGuide, "narrow phone editor guide").toBe(first.desktopGuide);
      expect.soft(second.drawer, "guest editor drawer").toBe(first.drawer);
      expect.soft(second.dock, "guest editor project dock").toBe(first.dock);
      expect.soft(second.baseline, "visible creative navigation").toEqual(first.baseline);
      expect.soft(second.overflowActions, "More Studio actions").toEqual(first.overflowActions);
      expect.soft(second.sceneActions, "scene menu actions").toEqual(first.sceneActions);
      expect.soft(second.exploreWidth, "horizontal Explore overflow").toBeLessThanOrEqual(width);
      expect.soft(second.width.document, "horizontal page overflow").toBeLessThanOrEqual(width);
    } finally {
      await legacy.context().close();
      await mounted.context().close();
    }
  });
}
