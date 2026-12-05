import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { campaignPricingHref, openPricing } from "./pricing.ts";

const origin = "https://app.example.test";
const pricing = "https://open-design.ai/pricing/";
const at = new Date("2026-11-22T00:00:00Z");
const entryId = "7d1c6f4e-6a1f-4c55-9a43-0c7a4a0a8f11";
const base = {
  pricing,
  authHandoff: undefined,
  locale: "zh-CN",
  trackingProduct: "openmotion",
  source: "openmotion_bf_banner",
  entryId,
  at,
} as const;

const assign = vi.fn<(url: string) => void>();
const open = vi.fn<(url: string, target: string, features: string) => void>();
const browser = { parent: {} as object, open };

beforeEach(() => {
  browser.parent = browser;
  vi.stubGlobal("window", browser);
  vi.stubGlobal("location", { origin, assign });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("campaignPricingHref", () => {
  it("matches Motion's pricing parameter values and the localized destination", () => {
    const url = new URL(
      campaignPricingHref({
        ...base,
        attribution: { utmCampaign: "black_friday_2026" },
      })!,
    );
    expect(url.origin + url.pathname).toBe("https://open-design.ai/zh/pricing/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      od_origin: "openmotion",
      od_entry_source: "openmotion_manage_subscription",
      od_entry_id: entryId,
      od_entry_at: "2026-11-22T00:00:00.000Z",
      utm_source: "openmotion",
      utm_medium: "banner",
      utm_campaign: "black_friday_2026",
    });
  });

  it.each([
    ["openmotion_bf_banner", "banner"],
    ["openmotion_bf_hero", "hero"],
    ["openmotion_bf_hub", "model_hub"],
    ["openmotion_header_pricing", "header"],
    ["openmotion_onetap", "onetap"],
  ] as const)("keeps the evergreen medium for %s", (source, medium) => {
    const url = new URL(
      campaignPricingHref({
        ...base,
        pricing: pricing + "?utm_campaign=expired",
        source,
        trackingProduct: "fixture-alpha",
        locale: "en",
      })!,
    );
    expect(url.pathname).toBe("/pricing/");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      od_origin: "fixture-alpha",
      utm_source: "fixture-alpha",
      utm_medium: medium,
      od_entry_source: "openmotion_manage_subscription",
    });
    expect(url.searchParams.has("utm_campaign")).toBe(false);
  });

  it("navigates in place from a top-level browser and uses a detached tab from an iframe", () => {
    openPricing(pricing);
    expect(assign).toHaveBeenCalledExactlyOnceWith(pricing);
    browser.parent = {};
    openPricing(pricing);
    expect(open).toHaveBeenCalledExactlyOnceWith(pricing, "_blank", "noopener,noreferrer");
  });

  it("opens the public pricing page in a detached tab from the desktop host", () => {
    Reflect.set(browser, "__OPENMOTION_HOST__", {
      info() {},
      capabilities() {},
      invoke() {},
      subscribe() {},
    });
    try {
      const href = campaignPricingHref({ ...base, authHandoff: "/identity/upgrade-handoff" })!;
      expect(new URL(href).origin).toBe("https://open-design.ai");
      openPricing(href);
      expect(open).toHaveBeenCalledExactlyOnceWith(href, "_blank", "noopener,noreferrer");
      expect(assign).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(browser, "__OPENMOTION_HOST__");
    }
  });
});
