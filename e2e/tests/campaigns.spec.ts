import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toPublicRegistry } from "@opendesignai/contracts";
import { expect, test, type Page } from "@playwright/test";
import registry from "../registry.json" with { type: "json" };
import { createGateway } from "../../apps/gateway/src/app.ts";
import { CAMPAIGNS_PATH } from "../../registry/campaign-schema.ts";
import { campaign, campaignDocument, campaignRoute, field, fileRoute } from "./campaign-fixture.ts";
import {
  consoleLog,
  expectNotReloaded,
  forbidDialogs,
  markPage,
  productRoot,
  storedValues,
  storeValues,
} from "./helpers.ts";

const at = "2026-12-05T09:00:00Z";
const { "shell.modal": modal, ...bannerPlacements } = campaign.placements;
const banner = (page: Page) => page.getByRole("complementary", { name: "Campaign banner" });
const closeBanner = (page: Page) => page.getByRole("button", { name: "Close campaign banner" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Winter launch" });

test.use({ locale: "en-US", timezoneId: "UTC" });
test.beforeEach(async ({ context }) => {
  await context.route("**/__od/registry", (route) =>
    route.fulfill({
      json: {
        ...toPublicRegistry(registry),
        home: registry.home,
        links: { ...registry.links, pricing: "/pricing" },
      },
    }),
  );
});

test("updates a live campaign from the gateway file and preserves its last valid copy on error", async ({
  page,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "od-campaign-e2e-"));
  try {
    const file = join(directory, "campaigns.json");
    const entry = {
      ...campaign,
      window: { startsAt: campaign.window.startsAt, endsAt: "2026-12-05T08:01:30Z" },
      placements: bannerPlacements,
    };
    const save = (value: unknown) => writeFile(file, JSON.stringify(campaignDocument(value)));
    await save(entry);
    let now = Date.parse(campaign.window.startsAt) - 3000;
    await page.route(
      campaignRoute,
      fileRoute(file, () => now),
    );
    await page.clock.install({ time: now - 1000 });
    await page.clock.pauseAt(now);
    const requested = page.waitForResponse(
      (response) => new URL(response.url()).pathname === CAMPAIGNS_PATH,
    );
    await page.goto("/alpha/explore");
    expect((await requested).ok()).toBe(true);
    await expect(productRoot(page, "alpha")).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await markPage(page);

    async function tick(ms: number) {
      now += ms;
      await page.clock.runFor(ms);
    }

    await tick(3500);
    await expect(banner(page)).toContainText("Winter offer");
    await expect(banner(page).locator("strong")).toHaveText("Winter");
    await expect(banner(page).getByRole("timer")).toHaveAttribute(
      "datetime",
      "2026-12-05T08:01:30.000Z",
    );
    await expect(page.getByText("Winter sale", { exact: true })).toBeVisible();

    const renamed = {
      ...entry,
      revision: 2,
      copy: {
        ...entry.copy,
        messages: { en: { ...entry.copy.messages.en, "banner.title": "Annual event" } },
      },
    };
    await save(renamed);
    await tick(60_000);
    await expect(banner(page)).toContainText("Annual event");
    await expect(banner(page).getByRole("timer")).toHaveAttribute(
      "datetime",
      "2026-12-05T08:01:30.000Z",
    );
    const extended = {
      ...renamed,
      revision: 3,
      window: { ...renamed.window, endsAt: "2026-12-05T08:03:00Z" },
    };
    await save(extended);
    await tick(60_000);
    await expect(banner(page)).toContainText("Annual event");
    await expect(banner(page).getByRole("timer")).toHaveAttribute(
      "datetime",
      "2026-12-05T08:03:00.000Z",
    );

    await save({ ...extended, window: { ...extended.window, endsAt: "invalid" } });
    await tick(57_000);
    await expect(banner(page)).toContainText("Annual event");
    await tick(4500);
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByText("Winter sale", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Pricing", exact: true })).toBeVisible();
    await expectNotReloaded(page);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("keeps both Pricing destinations and their navigation behavior with a campaign badge", async ({
  page,
  context,
}) => {
  let pricing = "/beta/settings?from=header#plans";
  let showBadge = false;
  await page.route("**/__od/registry", (route) =>
    route.fulfill({
      json: { ...toPublicRegistry(registry), links: { ...registry.links, pricing } },
    }),
  );
  await page.route(campaignRoute, (route) =>
    route.fulfill({
      json: {
        ...campaignDocument(campaign, at),
        campaigns: showBadge
          ? [
              {
                ...campaign,
                placements: { "shell.pricingBadge": bannerPlacements["shell.pricingBadge"] },
              },
            ]
          : [],
      },
    }),
  );
  await context.route("https://pricing.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Pricing destination</title>" }),
  );
  await page.clock.setFixedTime(new Date(at));
  forbidDialogs(page);
  const log = consoleLog(page);
  const link = () =>
    page.getByRole("link", { name: showBadge ? "Pricing Winter sale" : "Pricing", exact: true });
  function expectDestination(actual: string, original: URL) {
    const destination = new URL(actual);
    expect(destination.origin + destination.pathname + destination.hash).toBe(
      original.origin + original.pathname + original.hash,
    );
    expect(destination.searchParams.get("from")).toBe("header");
    expect(destination.searchParams.get("utm_campaign")).toBe(showBadge ? field : null);
    if (showBadge) expect(destination.searchParams.get("utm_medium")).toBe("header");
  }
  for (const active of [false, true]) {
    showBadge = active;
    pricing = "/beta/settings?from=header#plans";
    await page.goto("/alpha/editor");
    await page.getByLabel("Draft").fill("Unsaved draft");
    await expect(page.getByTestId("alpha-dirty")).toHaveText("unsaved · guarded");
    await markPage(page);
    const original = new URL(pricing, page.url());
    const leaveCount = log.filter((line) => line === "[alpha] leaveRequested navigate").length;
    await link().click();
    await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
    expect(log.filter((line) => line === "[alpha] leaveRequested navigate")).toHaveLength(
      leaveCount + 1,
    );
    expectDestination(page.url(), original);
    await expectNotReloaded(page);

    pricing = "https://pricing.example.test/plans?from=header#plans";
    await page.goto("/alpha/editor");
    if (showBadge) {
      const productUrl = page.url();
      const [popup] = await Promise.all([context.waitForEvent("page"), link().click()]);
      await expect(popup).toHaveTitle("Pricing destination");
      expectDestination(popup.url(), new URL(pricing));
      await expect(page).toHaveURL(productUrl);
      await popup.close();
    } else {
      await link().click();
      await expect(page).toHaveTitle("Pricing destination");
      expectDestination(page.url(), new URL(pricing));
      expect(new URL(page.url()).searchParams.get("utm_medium")).toBe("header");
    }
  }
});

test("uses refreshed cache headers to end an expired campaign", async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), "od-campaign-cache-"));
  try {
    const file = join(directory, "campaigns.json");
    const start = Date.parse(at);
    const endsAt = new Date(start + 240_000).toISOString();
    await writeFile(
      file,
      JSON.stringify(
        campaignDocument({
          ...campaign,
          window: { ...campaign.window, endsAt },
          placements: bannerPlacements,
        }),
      ),
    );
    let now = start;
    const app = createGateway({
      registry: { products: [] },
      campaignsPath: file,
      campaignClock: () => now,
    });
    const first = await app.request(CAMPAIGNS_PATH);
    expect(first.status).toBe(200);
    const body = await first.text();
    const etag = first.headers.get("etag")!;
    await page.route(campaignRoute, (route) =>
      route.fulfill({ body, headers: { ...Object.fromEntries(first.headers), age: "30" } }),
    );
    await page.clock.install({ time: start - 1000 });
    await page.clock.pauseAt(start);
    await page.goto("/alpha/explore");
    await expect(banner(page)).toBeVisible();
    await expect(banner(page).getByRole("timer")).toHaveText("Ends in 00:03:30");

    now = start + 300_000;
    const revalidated = await app.request(CAMPAIGNS_PATH, { headers: { "If-None-Match": etag } });
    expect(revalidated.status).toBe(304);
    await page.route(campaignRoute, (route) =>
      route.fulfill({
        body,
        headers: {
          ...Object.fromEntries(first.headers),
          ...Object.fromEntries(revalidated.headers),
          age: "0",
        },
      }),
    );
    const refreshed = page.waitForResponse(campaignRoute);
    await page.clock.runFor(60_000);
    await refreshed;
    await expect(banner(page)).toHaveCount(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("calibrates with Date and restores a dismissed banner at the next local midnight", async ({
  page,
}) => {
  const localTime = "2026-12-04T23:59:56Z";
  const entry = { ...campaign, placements: bannerPlacements };
  let requested = 0;
  await page.route(campaignRoute, (route) => {
    requested += 1;
    return route.fulfill({
      headers: { Date: new Date(at).toUTCString() },
      json: campaignDocument(entry),
    });
  });
  await page.clock.install({ time: Date.parse(localTime) - 1000 });
  await page.clock.pauseAt(new Date(localTime));
  await page.goto("/alpha/explore");
  await expect(banner(page)).toBeVisible();
  await expect(banner(page).getByRole("timer")).toHaveText("Ends in 11:00:00");
  await closeBanner(page).click();
  await expect(banner(page)).toHaveCount(0);
  expect(await storedValues(page, "local", [`od.shell.v1.campaign.${field}.dismissedOn`])).toEqual([
    "2026-12-04",
  ]);
  await page.clock.runFor(3000);
  await expect(banner(page)).toHaveCount(0);
  await page.clock.runFor(1100);
  await expect(banner(page)).toBeVisible();
  await expect(banner(page).getByRole("timer")).toHaveText("Ends in 10:59:56");
  expect(requested).toBe(1);
});

test("shares the launch modal's session cookie across subdomains and retains a session fallback", async ({
  page,
  context,
  baseURL,
}) => {
  await context.route(campaignRoute, (route) =>
    route.fulfill({ json: campaignDocument(campaign, at) }),
  );
  const open = (subdomain: string) => {
    const url = new URL("/alpha/explore", baseURL);
    url.hostname = `${subdomain}.campaign.localhost`;
    return url.href;
  };

  await page.goto(open("one"));
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator("body")).toHaveCSS("overflow", "hidden");
  expect(await context.cookies()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        name: "od_bf_magi2_modal_seen",
        value: "1",
        domain: ".campaign.localhost",
        expires: -1,
      }),
    ]),
  );
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("body")).toHaveCSS("overflow", "visible");

  const second = await context.newPage();
  await second.goto(open("two"));
  await expect(banner(second)).toBeVisible();
  await expect(dialog(second)).toHaveCount(0);
  await context.clearCookies();
  await second.close();
  await page.bringToFront();
  await page.reload();
  await expect(banner(page)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("accepts a console handoff and migrates existing shell activity storage while keeping the old keys", async ({
  page,
}) => {
  await page.route("**/campaign-storage", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Campaign storage</title>" }),
  );
  await page.goto("/campaign-storage");
  await storeValues(page, "local", { "openmotion.black-friday-banner.dismissed-on": "2026-12-05" });
  await storeValues(page, "session", { od_bf_magi2_modal_seen: "1" });
  await page.clock.setFixedTime(new Date(at));
  await page.route(campaignRoute, (route) =>
    route.fulfill({ json: campaignDocument(campaign, at) }),
  );
  await page.goto("/alpha/explore");
  await expect(page.getByText("Winter sale", { exact: true })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
  expect([
    ...(await storedValues(page, "local", [
      "openmotion.black-friday-banner.dismissed-on",
      "od.shell.v1.campaign.black_friday_2026.dismissedOn",
    ])),
    ...(await storedValues(page, "session", [
      "od_bf_magi2_modal_seen",
      "od.shell.v1.campaign.black_friday_2026.modalSeen",
    ])),
  ]).toEqual(["2026-12-05", "2026-12-05", "1", "1"]);

  await page.goto("/alpha/explore?keep=1&od_bf_seen=1#section");
  await expect(page).toHaveURL(/\/alpha\/explore\?keep=1#section$/u);
  await expect(dialog(page)).toHaveCount(0);
  expect(await page.context().cookies()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "od_bf_magi2_modal_seen", expires: -1 }),
    ]),
  );
});

test("does not render campaign surfaces in an embedded shell", async ({ page }) => {
  await page.route(campaignRoute, (route) =>
    route.fulfill({ json: campaignDocument(campaign, at) }),
  );
  await page.route("**/campaign-embed", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<iframe src="/alpha/explore"></iframe>',
    }),
  );
  const requested = page.waitForResponse(
    (response) => new URL(response.url()).pathname === CAMPAIGNS_PATH,
  );
  await page.goto("/campaign-embed");
  await requested;
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("link", { name: "Pricing", exact: true })).toBeVisible();
  await expect(frame.getByRole("complementary", { name: "Campaign banner" })).toHaveCount(0);
  await expect(frame.getByRole("dialog", { name: "Winter launch" })).toHaveCount(0);
  await expect(frame.getByText("Winter sale")).toHaveCount(0);
});

test("limits URL previews to the development shell", async ({ page }, info) => {
  await page.route(campaignRoute, (route) =>
    route.fulfill({
      json: campaignDocument(
        { ...campaign, placements: { "shell.modal": modal } },
        "2026-12-01T00:00:00Z",
      ),
    }),
  );
  const requested = page.waitForResponse(
    (response) => new URL(response.url()).pathname === CAMPAIGNS_PATH,
  );
  await page.goto(`/alpha/explore?od_campaign_preview=${field}`);
  await requested;
  await expect(productRoot(page, "alpha")).toBeVisible();
  if (info.project.name === "dev") {
    await expect(dialog(page)).toBeVisible();
    expect((await page.context().cookies()).some(({ name }) => name === modal.seen.cookie)).toBe(
      false,
    );
  } else {
    await expect(dialog(page)).toHaveCount(0);
  }
});

test("updates minute countdowns without ticking while the document is hidden", async ({ page }) => {
  const entry = {
    ...campaign,
    placements: bannerPlacements,
    copy: {
      ...campaign.copy,
      messages: {
        en: { ...campaign.copy.messages.en, "countdown.template": "Ends in {hours}:{minutes}" },
      },
    },
  };
  let serverTime = at;
  await page.route(campaignRoute, (route) =>
    route.fulfill({ json: campaignDocument(entry, serverTime) }),
  );
  await page.clock.install({ time: Date.parse(at) - 1000 });
  await page.clock.pauseAt(new Date(at));
  await page.goto("/alpha/explore");
  const timer = banner(page).getByRole("timer");
  await expect(timer).toHaveText("Ends in 11:00");
  await page.clock.runFor(59_000);
  await expect(timer).toHaveText("Ends in 11:00");
  const visibility = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.documentElement.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    }, hidden);
  await visibility(true);
  await page.clock.runFor(2100);
  await expect(timer).toHaveText("Ends in 11:00");
  serverTime = new Date(Date.parse(at) + 61_100).toISOString();
  await visibility(false);
  await expect(timer).toHaveText("Ends in 10:59");
});
