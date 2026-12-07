import { expect, test } from "@playwright/test";
import { motionSmoke } from "../env.ts";
import { campaign, campaignDocument, campaignRoute } from "../tests/campaign-fixture.ts";

test.skip(motionSmoke.compatibility || Boolean(motionSmoke.baseURL), "Uses the composed fixture");

const now = "2026-12-05T09:00:00Z";
const pricePromotion = {
  ...campaign,
  audience: { products: ["motion"], paths: ["/motion/"] },
  copy: { default: "en", messages: { en: { "badge.copy": "50% OFF" } } },
  placements: { "shell.pricingBadge": campaign.placements["shell.pricingBadge"] },
};

for (const promotion of [false, true]) {
  test(`keeps Pricing and the compact navigation aligned at 390px with ${promotion ? "a badge" : "the label"}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date(now));
    await page.route(campaignRoute, (route) =>
      route.fulfill({
        json: promotion
          ? campaignDocument(pricePromotion, now)
          : { schemaVersion: 1, serverTime: now, campaigns: [] },
      }),
    );
    await page.goto("/motion/cinema");
    await expect(page.locator(".om-cinema-home")).toBeVisible();
    const header = page.getByRole("banner");
    const pricing = header.getByRole("link", { name: /^Pricing/u });
    const label = pricing.getByText("Pricing", { exact: true });
    const badge = pricing.getByText("50% OFF", { exact: true });
    if (promotion) {
      await expect(badge).toBeInViewport({ ratio: 1 });
      await expect(label).toHaveCSS("position", "absolute");
    } else {
      await expect(label).toBeInViewport({ ratio: 1 });
      await expect(label).toHaveCSS("position", "static");
    }
    await page.evaluate(() => document.fonts.ready);
    const rail = header.getByRole("navigation", { name: "Creative studio" });
    const more = rail.getByRole("button", { name: "More Studio", exact: true });
    await expect(rail.getByRole("button", { name: "Image", exact: true })).toBeVisible();
    await expect(rail.getByRole("button", { name: "Video", exact: true })).toHaveCount(0);
    await expect
      .poll(async () => Math.abs(((await more.boundingBox())?.x ?? 0) - 148))
      .toBeLessThanOrEqual(4);
    await expect
      .poll(async () => Math.abs(((await pricing.boundingBox())?.width ?? 0) - 89))
      .toBeLessThanOrEqual(4);
    await info.attach("compact-header", {
      body: await header.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await more.press("Enter");
    await expect(page.getByRole("button", { name: "Video", exact: true })).toBeVisible();
  });
}
