import { expect } from "@playwright/test";
import { at, button, test, visit } from "./billing-fixture.ts";
import { campaign, campaignDocument, campaignRoute, field } from "./campaign-fixture.ts";
import { productRoot } from "./helpers.ts";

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
      targetPath: medium === "banner" ? "/pricing" : "/cloud/dashboard?billing=plan",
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
        targetPath: "/cloud/dashboard?billing=plan",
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

    const pending = await page.evaluate(() => {
      const { sessionStorage: session } = window;
      return JSON.parse(
        session.getItem("od.shell.v1.billing.pending-checkout") ?? "null",
      ) as unknown;
    });
    expect.soft(pending).toMatchObject({ at: Date.parse(at), fields: { entry_id: entryId } });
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
