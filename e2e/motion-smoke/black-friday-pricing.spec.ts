import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import campaignFile from "../../registry/campaigns.json" with { type: "json" };
import { motionSmoke } from "../env.ts";
import { motionPaths } from "./motion-api.ts";

const campaign = campaignFile.campaigns.find(({ id }) => id === "black_friday_2026")!;
const ends = Date.parse(campaign.window.endsAt);

test.skip(
  Boolean(motionSmoke.baseURL) || motionSmoke.image === "od-platform-gateway:compat",
  "Requires the current composed shell build",
);

async function installCampaign(page: Page, context: BrowserContext, signedIn: boolean) {
  await page.clock.install({ time: ends - 60_000 });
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
}

for (const signedIn of [false, true]) {
  test(`Black Friday Pricing uses the same handoff and expires in place (signed in: ${signedIn})`, async ({
    page,
    context,
  }) => {
    await installCampaign(page, context, signedIn);
    await context.route("https://open-design.ai/cloud/dashboard?*", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Billing console</title>" }),
    );
    await page.goto("/motion/explore");
    const header = page.getByRole("banner");
    const pricing = header.locator("a.od-chrome-pricing");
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

    const source = new URL(page.url());
    const consoleOffer = page.getByRole("dialog").getByRole("link", { name: "Start Unlimited" });
    const consoleHref = new URL((await consoleOffer.getAttribute("href"))!);
    await consoleOffer.click();
    await expect(page).toHaveTitle("Billing console");
    const target = new URL(page.url());
    expect(target.origin + target.pathname).toBe("https://open-design.ai/cloud/dashboard");
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      billing: "plan",
      od_entry_id: consoleHref.searchParams.get("od_entry_id"),
      od_bf_placement: "black_friday_modal",
      od_bf_source_origin: source.origin,
      od_bf_source_path: source.pathname,
      utm_campaign: campaign.id,
      utm_medium: "modal",
    });

    await page.goto("/settings/account");
    const accountOffer = page.getByRole("region", { name: /7 days of unlimited use/u });
    await expect(accountOffer).toBeVisible();
    await expect(accountOffer).toHaveCSS("background-image", /url\(/u);
    const modelImages = accountOffer.locator("img");
    await expect(modelImages).toHaveCount(4);
    await expect
      .poll(() =>
        modelImages.evaluateAll((images) =>
          images.every((image) => image instanceof HTMLImageElement && image.naturalWidth > 0),
        ),
      )
      .toBe(true);
    const offerAction = accountOffer.getByRole("button", {
      name: signedIn ? "Upgrade to Plus" : "Sign in now",
    });
    await expect(offerAction).toBeVisible();
    await offerAction.hover();
    await expect(offerAction).toHaveCSS("background-color", "rgb(53, 53, 53)");
    if (!signedIn) {
      const originalViewport = page.viewportSize()!;
      for (const { width, height, maxCardHeight, separators } of [
        { width: 1440, height: 900, maxCardHeight: 200, separators: 3 },
        { width: 390, height: 844, maxCardHeight: 310, separators: 0 },
      ]) {
        await page.setViewportSize({ width, height });
        await expect
          .poll(async () => (await accountOffer.boundingBox())?.height ?? Infinity)
          .toBeLessThan(maxCardHeight);
        await expect(accountOffer.locator(".od-account-campaign__separator:visible")).toHaveCount(
          separators,
        );
      }
      await page.setViewportSize(originalViewport);
    }
    await page.goto("/motion/explore");
    await expect(pricing).toHaveText(/50% OFF/u);

    await page.clock.pauseAt(ends - 1);
    await expect(pricing).toHaveText(/50% OFF/u);
    await page.clock.runFor(100);
    await expect(pricing).toHaveText(/Free credits/u);
    await expect(pricing).not.toHaveAttribute("href", /utm_campaign/u);
    await expect(page).toHaveURL(/\/motion\/explore$/u);
    await page.clock.resume();
    await page.goto("/settings/account");
    await expect(page.getByRole("heading", { name: "Account", exact: true })).toBeVisible();
    await expect(accountOffer).toHaveCount(0);
  });
}

test("localizes the Black Friday account plan label", async ({ page, context }) => {
  await installCampaign(page, context, false);
  await page.goto("/settings/appearance");
  await page.locator("#od-settings-language").selectOption("de");
  await page.goto("/settings/account");
  const offer = page.getByRole("region", { name: /7 Tage unbegrenzt nutzen/u });
  await expect(offer.getByText("Jahres-Pro & Max", { exact: true })).toBeVisible();
});
