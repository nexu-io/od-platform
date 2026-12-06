import type { Route } from "@playwright/test";
import { createGateway } from "../../apps/gateway/src/app.ts";
import { CAMPAIGNS_PATH } from "../../registry/campaign-schema.ts";

export const campaignRoute = `**${CAMPAIGNS_PATH}`;
export const field = "black_friday_2026";
export const campaign = {
  id: field,
  revision: 1,
  window: { startsAt: "2026-12-05T08:00:00Z", endsAt: "2026-12-07T08:00:00Z" },
  audience: { products: ["alpha"], paths: ["/alpha/"] },
  attribution: { utmCampaign: field, entrySource: "openmotion_manage_subscription" },
  countdown: { mode: "rolling", cycle: "PT12H", anchor: "2026-12-05T08:00:00Z", capAtEnd: true },
  copy: {
    default: "en",
    messages: {
      en: {
        "banner.title": "**Winter** offer",
        "banner.cta": "Claim winter offer",
        "modal.title": "Winter launch",
        "modal.description": "Try our **winter** offer.",
        "modal.cta": "Start winter offer",
        "badge.copy": "Winter sale",
        "countdown.template": "Ends in {hours}:{minutes}:{seconds}",
      },
    },
  },
  placements: {
    "shell.banner": {
      priority: 10,
      dismiss: "local-day",
      cta: { kind: "pricing", medium: "banner" },
    },
    "shell.modal": {
      variant: "magi2",
      seen: {
        cookie: "od_bf_magi2_modal_seen",
        domain: ".campaign.localhost",
        handoffParam: "od_bf_seen",
      },
      excludeModes: ["embedded", "desktop"],
      cta: { kind: "console", medium: "modal" },
    },
    "shell.pricingBadge": { text: "badge.copy" },
  },
};

export function campaignDocument(entry: unknown, serverTime?: string) {
  return { schemaVersion: 1, campaigns: [entry], ...(serverTime && { serverTime }) };
}

export function fileRoute(file: string, now: () => number) {
  const app = createGateway({
    registry: { products: [] },
    campaignsPath: file,
    campaignClock: now,
  });
  return async (route: Route) => {
    const response = await app.request(CAMPAIGNS_PATH, { headers: route.request().headers() });
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  };
}
