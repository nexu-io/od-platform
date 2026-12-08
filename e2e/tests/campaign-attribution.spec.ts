import { LEAVE_GUARD_TIMEOUT_MS } from "@opendesignai/contracts";
import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { at, button, test, visit } from "./billing-fixture.ts";
import { campaign, campaignDocument, campaignRoute, field } from "./campaign-fixture.ts";
import { installNativeFixture, nativeCalls } from "./desktop-native.fixture.ts";
import { consoleLog, expectNotReloaded, markPage, productRoot, storedValues } from "./helpers.ts";

type Telemetry = { telemetry: { event: string; properties: Record<string, unknown> }[] };
type Click = Parameters<Locator["click"]>[0];

const pricingBadge = (page: Page) => page.getByRole("link", { name: "Pricing Winter sale" });
const pricingClicks = ({ telemetry }: Telemetry, entryId: string | null) =>
  telemetry.filter(
    ({ event, properties }) =>
      event === "ui_click" &&
      properties.element === "open_pricing" &&
      properties.entry_id === entryId,
  );
const checkoutReturns = ({ telemetry }: Telemetry) =>
  telemetry.filter(({ event }) => event === "entitlement_refresh_result");

async function routeBadge(context: BrowserContext) {
  const badge = campaign.placements["shell.pricingBadge"];
  await context.route(campaignRoute, (route) =>
    route.fulfill({
      json: campaignDocument(
        { ...campaign, placements: { "shell.pricingBadge": badge } },
        "2026-12-05T09:00:00Z",
      ),
    }),
  );
  await context.route("https://pricing.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Pricing</title>" }),
  );
}

async function opened(page: Page, open: () => Promise<void>) {
  const [tab] = await Promise.all([page.context().waitForEvent("page"), open()]);
  await tab.waitForURL((url) => url.protocol === "https:" || url.protocol === "http:", {
    waitUntil: "load",
  });
  return tab;
}

function entryOf(destination: string, time: unknown = at) {
  const params = new URL(destination).searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    from: "header",
    od_origin: "fixture-alpha",
    od_entry_source: "openmotion_manage_subscription",
    od_entry_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
    od_entry_at: time,
    utm_source: "fixture-alpha",
    utm_medium: "header",
    utm_campaign: field,
  });
  return params.get("od_entry_id");
}

async function pendingEntry(page: Page) {
  const [saved] = await storedValues(page, "session", ["od.shell.v1.billing.pending-checkout"]);
  return saved && (JSON.parse(saved) as { fields: { entry_id: string } }).fields.entry_id;
}

for (const medium of ["banner", "modal"] as const) {
  test(`sends Motion-compatible ${medium} attribution through billing and tracking`, async ({
    page,
    upstream,
  }) => {
    const placement = medium === "banner" ? "shell.banner" : "shell.modal";
    const text = medium === "banner" ? "Claim winter offer" : "Start winter offer";
    const { [placement]: shown } = campaign.placements;
    await page.route(campaignRoute, (route) =>
      route.fulfill({
        json: campaignDocument(
          { ...campaign, placements: { [placement]: shown } },
          "2026-12-05T09:00:00Z",
        ),
      }),
    );
    await page.clock.setFixedTime(new Date(at));
    await page.goto("/alpha/explore");
    await expect(page.locator("button").filter({ hasText: /^Sign out$/u })).toBeVisible();
    await expect(button(page, text)).toBeVisible();
    await expect
      .poll(() =>
        upstream.telemetry.some(
          ({ event, properties }) =>
            event === "surface_view" &&
            properties.area === "campaign_banner" &&
            properties.element === medium &&
            properties.campaign_id === field,
        ),
      )
      .toBe(true);
    await button(page, text).click();
    await expect(page).toHaveTitle("Pricing");
    expect(upstream.handoffs).toHaveLength(1);
    const params = new URLSearchParams(upstream.handoffs[0]);
    const entryId = params.get("od_entry_id");
    expect(Object.fromEntries(params)).toMatchObject({
      targetPath: medium === "banner" ? "/pricing" : "/dashboard?billing=plan",
      od_origin: "fixture-alpha",
      od_entry_source: "openmotion_manage_subscription",
      od_entry_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      od_entry_at: "2026-11-22T00:00:00.000Z",
      utm_source: "fixture-alpha",
      utm_medium: medium,
      utm_campaign: field,
    });
    await expect
      .poll(
        () =>
          upstream.telemetry.find(
            ({ event, properties }) =>
              event === "ui_click" &&
              properties.area === "campaign_banner" &&
              properties.element === "claim_offer" &&
              properties.entry_id === entryId,
          )?.properties,
      )
      .toMatchObject({ campaign_id: field, hook_id: "bf_banner" });
  });
}

test("forwards console modal source attribution and filters landing control parameters", async ({
  context,
  page,
  upstream,
}) => {
  const modal = campaign.placements["shell.modal"];
  await context.route(campaignRoute, (route) =>
    route.fulfill({
      json: campaignDocument(
        { ...campaign, placements: { "shell.modal": modal } },
        "2026-12-05T09:00:00Z",
      ),
    }),
  );
  await context.route("https://console.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Console destination</title>" }),
  );
  for (const handoff of [false, true]) {
    upstream.upgradeHandoffEnabled = handoff;
    await context.clearCookies();
    const source = handoff ? await context.newPage() : page;
    await source.clock.setFixedTime(new Date(at));
    await source.goto(
      "/alpha/explore?gclid=abc&partner=p1&partner=p2&utm_content=winter&billing=annual&od_entry_id=ignored&auth_token=ignored&bf_modal_variant=ignored&od_bf_placement=ignored&targetPath=%2Funrelated",
    );
    const origin = new URL(source.url()).origin;
    await expect(button(source, "Sign out")).toBeVisible();
    await button(source, "Start winter offer").click();
    await expect(source).toHaveTitle(handoff ? "Pricing" : "Console destination");
    const destination = new URL(source.url());
    const params = handoff ? new URLSearchParams(upstream.handoffs[0]) : destination.searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      gclid: "abc",
      utm_content: "winter",
      od_bf_source_origin: origin,
      od_bf_source_path: "/alpha/explore",
      od_bf_placement: "black_friday_modal",
      od_entry_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
    });
    expect(params.getAll("partner")).toEqual(["p1", "p2"]);
    for (const key of ["auth_token", "bf_modal_variant"]) expect(params.has(key)).toBe(false);
    if (handoff) {
      expect(upstream.handoffs).toHaveLength(1);
      expect(Object.fromEntries(params)).toMatchObject({
        targetPath: "/dashboard?billing=plan",
        requireAuth: "1",
        expectedAppUserId: "billing-user",
      });
    } else {
      expect(destination.origin + destination.pathname).toBe(
        "https://console.example.test/cloud/dashboard",
      );
      expect(params.get("billing")).toBe("plan");
      expect(params.has("targetPath")).toBe(false);
    }
    await expect
      .poll(() =>
        upstream.telemetry.some(
          ({ event, properties }) =>
            event === "ui_click" &&
            properties.element === "claim_offer" &&
            properties.entry_id === params.get("od_entry_id"),
        ),
      )
      .toBe(true);
  }
});

test("closes a claimed modal after an in-app navigation and shows it once per session", async ({
  page,
  upstream,
}) => {
  const modal = {
    ...campaign.placements["shell.modal"],
    cta: { kind: "path", medium: "modal", to: "/alpha/editor" },
  };
  await page.route(campaignRoute, (route) =>
    route.fulfill({
      json: campaignDocument(
        { ...campaign, placements: { "shell.modal": modal } },
        "2026-12-05T09:00:00Z",
      ),
    }),
  );
  await page.clock.setFixedTime(new Date(at));
  await page.goto("/alpha/explore");
  await expect(button(page, "Sign out")).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Winter launch" });
  await dialog.getByRole("button", { name: "Start winter offer" }).click();
  await expect(page).toHaveURL(/\/alpha\/editor$/u);
  await expect(dialog).toHaveCount(0);
  await page.getByLabel("Draft").click();
  await expect(page.getByLabel("Draft")).toBeFocused();
  await page.reload();
  await expect(productRoot(page, "alpha")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() =>
      upstream.telemetry.filter(
        ({ event, properties }) =>
          event === "ui_click" &&
          properties.area === "campaign_banner" &&
          properties.element === "claim_offer",
      ),
    )
    .toHaveLength(1);
});

test.describe("Pricing badge", () => {
  test.beforeEach(async ({ context, page, upstream }) => {
    await routeBadge(context);
    await visit(page);
    await expect
      .poll(() => upstream.tracert.some(({ event }) => event === "session_start"))
      .toBe(true);
  });

  test("correlates the signed-in Pricing click with the return refresh", async ({
    page,
    context,
    upstream,
  }) => {
    const [pricing] = await Promise.all([
      context.waitForEvent("page"),
      page.getByRole("link", { name: "Pricing Winter sale" }).click(),
    ]);
    await expect(pricing).toHaveTitle("Pricing");
    const params = new URL(pricing.url()).searchParams;
    const entryId = params.get("od_entry_id");
    expect(entryId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(params.get("utm_medium")).toBe("header");
    expect(params.get("utm_campaign")).toBe(field);

    const [pending] = await storedValues(page, "session", ["od.shell.v1.billing.pending-checkout"]);
    expect
      .soft(JSON.parse(pending ?? "null"))
      .toMatchObject({ at: Date.parse(at), fields: { entry_id: entryId } });
    await expect.soft
      .poll(() =>
        upstream.telemetry.filter(
          ({ event, properties }) =>
            event === "ui_click" &&
            properties.element === "open_pricing" &&
            properties.entry_id === entryId,
        ),
      )
      .toHaveLength(1);

    upstream.plan = "pro";
    await pricing.close();
    await page.reload();
    await expect(button(page, "Sign out")).toBeVisible();
    await expect.soft.poll(() => upstream.summaryCalls).toContain("?refresh=true");
    await expect.soft
      .poll(() =>
        upstream.telemetry.filter(
          ({ event, properties }) =>
            event === "entitlement_refresh_result" &&
            properties.entry_id === entryId &&
            properties.plan_after === "pro",
        ),
      )
      .toHaveLength(1);
  });

  test("uses a fresh entry ID and click time for each Pricing click", async ({ page, context }) => {
    const ids = new Set<string | null>();
    const entryTimes = [];
    const times = [15_000, 30_000].map((offset) => new Date(Date.parse(at) + offset));
    for (const time of times) {
      await page.clock.setFixedTime(time);
      const [pricing] = await Promise.all([
        context.waitForEvent("page"),
        page.getByRole("link", { name: "Pricing Winter sale" }).click(),
      ]);
      await expect(pricing).toHaveTitle("Pricing");
      const params = new URL(pricing.url()).searchParams;
      const entryId = params.get("od_entry_id");
      expect(entryId).toMatch(/^[0-9a-f-]{36}$/u);
      ids.add(entryId);
      entryTimes.push(params.get("od_entry_at"));
      await pricing.close();
    }
    expect.soft(ids.size).toBe(2);
    expect(entryTimes).toEqual(times.map((time) => time.toISOString()));
  });
});

test.describe("Pricing badge entry", () => {
  const https = "https://pricing.example.test/pricing/?from=header";
  const internal = "/beta/settings?from=header";
  test.beforeEach(async ({ context, upstream }) => {
    upstream.pricing = https;
    await routeBadge(context);
  });

  test("opens HTTPS Pricing in a new tab with a fresh attributed entry for a click or Enter", async ({
    page,
    upstream,
  }) => {
    await visit(page);
    const inputs = [() => pricingBadge(page).click(), () => pricingBadge(page).press("Enter")];
    for (const [index, open] of inputs.entries()) {
      const time = new Date(Date.parse(at) + (index + 1) * 15_000).toISOString();
      await page.clock.setFixedTime(time);
      await markPage(page);
      const pricing = await opened(page, open);
      await expect(pricing).toHaveTitle("Pricing");
      await expect(page).toHaveURL(/\/alpha\/explore$/u);
      await expectNotReloaded(page);
      const entryId = entryOf(pricing.url(), time);
      await expect.poll(() => pendingEntry(page)).toBe(entryId);
      await expect.poll(() => pricingClicks(upstream, entryId)).toHaveLength(1);

      upstream.plan = "pro";
      await pricing.close();
      await page.reload();
      await expect(button(page, "Sign out")).toBeVisible();
      await expect
        .poll(() => checkoutReturns(upstream).map(({ properties }) => properties.entry_id))
        .toEqual(expect.arrayContaining([entryId]));
    }
  });

  for (const desktop of [false, true]) {
    test(`sends internal Pricing through the leave flow and remembers it only after leaving (desktop = ${desktop})`, async ({
      page,
      upstream,
    }) => {
      upstream.pricing = internal;
      if (desktop) await installNativeFixture(page, { locale: "en" });
      const log = consoleLog(page);
      const requests = () =>
        log.filter((line) => line === "[alpha] leaveRequested navigate").length;
      const question = page.getByRole("dialog", { name: "Leave this page?" });
      async function askToLeave() {
        await page.getByLabel("Save when the shell asks to leave").uncheck();
        await page.getByLabel("Draft").fill("Unsaved draft");
        await expect(page.getByTestId("alpha-dirty")).toHaveText("unsaved · guarded");
        const before = requests();
        await pricingBadge(page).click();
        await expect.poll(requests).toBe(before + 1);
        await page.clock.fastForward(LEAVE_GUARD_TIMEOUT_MS);
        await expect(question).toBeVisible();
        expect(await pendingEntry(page)).toBeNull();
      }
      await page.clock.install({ time: new Date(at) });
      await page.goto("/alpha/editor");
      await expect(button(page, "Sign out")).toBeVisible();

      await askToLeave();
      await question.getByRole("button", { name: "Stay", exact: true }).click();
      await expect(page).toHaveURL(/\/alpha\/editor$/u);
      expect(await pendingEntry(page)).toBeNull();
      expect(await nativeCalls(page, "openExternal")).toHaveLength(0);
      const summaries = upstream.summaryCalls.length;
      await page.getByLabel("Draft").fill("");
      await page.reload();
      await expect(button(page, "Sign out")).toBeVisible();
      expect(upstream.summaryCalls.slice(summaries)).not.toContain("?refresh=true");
      expect(checkoutReturns(upstream)).toEqual([]);

      await askToLeave();
      await question.getByRole("button", { name: "Leave", exact: true }).click();
      await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
      expect(new URL(page.url()).pathname).toBe("/beta/settings");
      expect(await nativeCalls(page, "openExternal")).toHaveLength(0);
      const entryId = entryOf(page.url(), expect.any(String));
      await expect.poll(() => pendingEntry(page)).toBe(entryId);
      await expect.poll(() => pricingClicks(upstream, entryId)).toHaveLength(1);
      upstream.plan = "pro";
      await page.reload();
      await expect
        .poll(() => checkoutReturns(upstream).map(({ properties }) => properties.entry_id))
        .toEqual([entryId]);
    });
  }

  test("keeps campaign attribution when middle, Shift or Ctrl/Meta clicks open Pricing natively", async ({
    page,
    upstream,
  }) => {
    const clicks: Click[] = [
      { button: "middle" },
      { modifiers: ["Shift"] },
      { modifiers: ["ControlOrMeta"] },
    ];
    for (const pricing of [https, internal]) {
      upstream.pricing = pricing;
      await visit(page);
      const target = new URL(pricing, page.url());
      for (const click of clicks) {
        const tab = await opened(page, () => pricingBadge(page).click(click));
        const destination = new URL(tab.url());
        expect(destination.origin + destination.pathname).toBe(target.origin + target.pathname);
        entryOf(tab.url());
        await expect(page).toHaveURL(/\/alpha\/explore$/u);
        await tab.close();
      }
    }
  });

  test("uses native external Pricing for modified clicks on an active desktop badge", async ({
    page,
    context,
    upstream,
  }) => {
    await installNativeFixture(page, { locale: "en" });
    await visit(page);
    const clicks: Click[] = [
      { button: "middle" },
      { modifiers: ["Shift"] },
      { modifiers: ["ControlOrMeta"] },
    ];
    const entries = new Set<string | null>();
    for (const [index, click] of clicks.entries()) {
      await pricingBadge(page).click(click);
      await expect.poll(() => nativeCalls(page, "openExternal")).toHaveLength(index + 1);
      const calls = await nativeCalls(page, "openExternal");
      const entryId = entryOf(String(calls[index]?.params?.url));
      entries.add(entryId);
      await expect.poll(() => pendingEntry(page)).toBe(entryId);
      await expect.poll(() => pricingClicks(upstream, entryId)).toHaveLength(1);
      expect(context.pages()).toHaveLength(1);
      await expect(page).toHaveURL(/\/alpha\/explore$/u);
    }
    expect(entries.size).toBe(clicks.length);
  });

  test("keeps the signed-out Pricing click attributed as before", async ({ page, upstream }) => {
    upstream.signedIn = false;
    await visit(page, false);
    await markPage(page);
    const pricing = await opened(page, () => pricingBadge(page).click());
    await expect(pricing).toHaveTitle("Pricing");
    const entryId = entryOf(pricing.url());
    await expect(page).toHaveURL(/\/alpha\/explore$/u);
    await expectNotReloaded(page);
    await expect(button(page, "Sign in")).toBeVisible();
    expect([upstream.login, upstream.handoffs]).toEqual([[], []]);
    await expect.poll(() => pricingClicks(upstream, entryId)).toHaveLength(1);
  });

  test("gives consecutive Pricing opens their own entry IDs and times", async ({ page }) => {
    await visit(page);
    const clicks: Click[] = [{}, { button: "middle" }, {}, { button: "middle" }];
    const entries = new Set<string | null>();
    for (const [index, click] of clicks.entries()) {
      const time = new Date(Date.parse(at) + (index + 1) * 15_000).toISOString();
      await page.clock.setFixedTime(time);
      const pricing = await opened(page, () => pricingBadge(page).click(click));
      entries.add(entryOf(pricing.url(), time));
      await pricing.close();
    }
    expect(entries.size).toBe(clicks.length);
  });

  test("keeps an internal Pricing alias as a shell link without an active campaign", async ({
    page,
    upstream,
  }) => {
    await page.route(campaignRoute, (route) =>
      route.fulfill({ json: { ...campaignDocument(campaign, at), campaigns: [] } }),
    );
    upstream.pricing = internal;
    await visit(page);
    const link = page.getByRole("link", { name: "Pricing", exact: true });
    await expect(link).toHaveAttribute("href", internal);
    await link.click();
    await expect(page.getByTestId("beta-title")).toHaveText("Beta settings");
    expect(page.url()).toBe(new URL(internal, page.url()).href);
    expect(
      upstream.telemetry.filter(({ properties }) => properties.element === "open_pricing"),
    ).toEqual([]);
    expect(await pendingEntry(page)).toBeNull();
  });
});
