import { expect, test } from "@playwright/test";
import campaignFile from "../../registry/campaigns.json" with { type: "json" };
import { motionSmoke } from "../env.ts";
import { motionPaths } from "./motion-api.ts";

const campaign = campaignFile.campaigns.find(({ id }) => id === "black_friday_2026")!;
const ends = Date.parse(campaign.window.endsAt);

test.skip(
  Boolean(motionSmoke.baseURL) || motionSmoke.image === "od-platform-gateway:compat",
  "Requires the current composed shell build",
);

for (const signedIn of [false, true]) {
  test(`Black Friday Pricing uses the same handoff and expires in place (signed in: ${signedIn})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.clock.install({ time: ends - 60_000 });
    await context.addCookies([{ name: "od_bf_magi2_modal_seen", value: "1", url: baseURL! }]);
    await context.route("**/__od/campaigns", (route) =>
      route.fulfill({
        headers: { date: "" },
        json: campaignFile,
      }),
    );
    await context.route(`**${motionPaths.account}*`, (route) =>
      route.fulfill({
        status: signedIn ? 200 : 401,
        json: {
          authenticated: signedIn,
          authMode: "oidc",
          upgradeHandoffEnabled: true,
          ...(signedIn && {
            user: { id: "test-user", appUserId: "test-app-user" },
            billing: { plan: "free" },
          }),
        },
      }),
    );
    await page.goto("/motion/explore");
    const header = page.getByRole("banner");
    const pricing = header.locator("a.od-motion-pricing");
    await expect(pricing).toHaveText(/50% OFF/u);
    await expect
      .poll(async () => {
        const url = new URL((await pricing.getAttribute("href")) ?? "", page.url());
        return {
          path: url.pathname,
          target: url.searchParams.get("targetPath"),
          account: url.searchParams.get("expectedAppUserId"),
          campaign: url.searchParams.get("utm_campaign"),
          medium: url.searchParams.get("utm_medium"),
          source: url.searchParams.get("od_entry_source"),
        };
      })
      .toEqual({
        path: "/auth/upgrade-handoff",
        target: "/pricing",
        account: signedIn ? "test-app-user" : null,
        campaign: campaign.id,
        medium: "header",
        source: "openmotion_manage_subscription",
      });

    await page.goto("/settings/account");
    const accountOffer = page.getByRole("region", { name: /7 days of unlimited use/u });
    await expect(accountOffer).toBeVisible();
    await expect(
      accountOffer.getByRole("button", {
        name: signedIn ? "Upgrade to Plus" : "Sign in now",
      }),
    ).toBeVisible();
    await page.goto("/motion/explore");
    await expect(pricing).toHaveText(/50% OFF/u);

    await page.clock.pauseAt(ends - 1);
    await expect(pricing).toHaveText(/50% OFF/u);
    await page.clock.runFor(1);
    await expect(pricing).toHaveText(/Free credits/u);
    await expect(pricing).not.toHaveAttribute("href", /utm_campaign/u);
    await expect(page).toHaveURL(/\/motion\/explore$/u);
    await page.clock.resume();
    await page.goto("/settings/account");
    await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    await expect(accountOffer).toHaveCount(0);
  });
}
