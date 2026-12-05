import { afterEach, expect, it, vi } from "vitest";
import { createCampaignAttribution } from "./campaigns.ts";

const serverTime = "2026-11-22T00:00:00Z";
const document = {
  schemaVersion: 1,
  campaigns: [
    {
      id: "campaign-id",
      window: { startsAt: "2026-11-21T23:00:00Z", endsAt: "2026-11-22T01:00:00Z" },
      audience: { products: ["alpha"] },
      attribution: { entrySource: "registered_source", utmCampaign: "campaign-utm" },
      placements: {
        "alpha:promo": { startsAt: serverTime, cta: { medium: "model_hub" } },
      },
    },
  ],
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("resolves the configured source and medium for the active product and placement", async () => {
  vi.setSystemTime(new Date("2026-11-21T20:00:00Z"));
  const request = vi.fn<typeof fetch>(async () =>
    Response.json(document, {
      headers: { Date: new Date(serverTime).toUTCString() },
    }),
  );
  vi.stubGlobal("fetch", request);
  const campaigns = createCampaignAttribution();
  await campaigns.refresh();
  expect(request).toHaveBeenCalledWith(
    "/__od/campaigns",
    expect.objectContaining({ credentials: "same-origin", redirect: "error" }),
  );

  const attribution = { campaignId: "campaign-id", placement: "alpha:promo" };
  expect(campaigns.resolve(new Date(), "alpha", attribution)).toEqual({
    campaignId: "campaign-id",
    placement: "alpha:promo",
    entrySource: "registered_source",
    utmCampaign: "campaign-utm",
    medium: "model_hub",
  });
  expect(campaigns.resolve(new Date(), "beta", attribution)).toBeUndefined();
  expect(
    campaigns.resolve(new Date(), "alpha", { ...attribution, campaignId: "other" }),
  ).toBeUndefined();
  expect(
    campaigns.resolve(new Date(), "alpha", { ...attribution, placement: "other" }),
  ).toBeUndefined();
  expect(campaigns.resolve(new Date("2026-11-21T19:59:59Z"), "alpha", attribution)).toBeUndefined();
  expect(campaigns.resolve(new Date("2026-11-21T21:00:00Z"), "alpha", attribution)).toBeUndefined();
});
