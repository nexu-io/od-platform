import { expect } from "@playwright/test";
import { at, button, test } from "./billing-fixture.ts";
import { campaign, campaignDocument, campaignRoute, field } from "./campaign-fixture.ts";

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
