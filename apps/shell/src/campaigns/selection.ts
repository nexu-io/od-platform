import { negotiateLocale, type SessionAccount } from "@opendesignai/contracts";
import {
  campaignCycleMs,
  type Campaign,
  type CampaignSlot,
} from "../../../../registry/campaign-schema.ts";
import type { CampaignPlacement } from "../../../../registry/campaign-types.ts";
import type { pricingMode } from "../session/pricing.ts";

export type CampaignAudience = {
  product: string | undefined;
  path: string;
  mode: ReturnType<typeof pricingMode>;
  state: SessionAccount["state"];
};

export function matchesAudience(campaign: Campaign, product?: string, context?: CampaignAudience) {
  const { audience } = campaign;
  return (
    (!audience.products.length || (product !== undefined && audience.products.includes(product))) &&
    (!audience.paths.length ||
      (context !== undefined &&
        audience.paths.some((prefix) => {
          const base = prefix.replace(/\/$/u, "");
          return context.path === base || context.path.startsWith(`${base}/`);
        }))) &&
    (!audience.modes.length || (context !== undefined && audience.modes.includes(context.mode))) &&
    (audience.signedIn === "any" || context?.state === audience.signedIn)
  );
}

export function placementWindow(campaign: Campaign, slot?: CampaignSlot) {
  const start = Date.parse(campaign.window.startsAt);
  const end = Date.parse(campaign.window.endsAt);
  return {
    startsAt: slot?.startsAt ? Math.max(start, Date.parse(slot.startsAt)) : start,
    endsAt: slot?.endsAt ? Math.min(end, Date.parse(slot.endsAt)) : end,
  };
}

export function acceptsMode(slot: CampaignSlot | undefined, mode?: CampaignAudience["mode"]) {
  return !slot?.excludeModes?.length || (mode !== undefined && !slot.excludeModes.includes(mode));
}

type Candidate = {
  campaign: Campaign;
  slot: CampaignSlot;
  placement: string;
  startsAt: number;
  endsAt: number;
};

export function selectPlacements(
  campaigns: readonly Campaign[],
  audience: CampaignAudience,
  now: number,
  previewId: string | null = null,
) {
  const chosen = new Map<string, Candidate>();
  let nextAt = Infinity;
  for (const campaign of campaigns) {
    if (previewId && campaign.id !== previewId) continue;
    if (!matchesAudience(campaign, audience.product, audience)) continue;
    for (const [placement, slot] of Object.entries(campaign.placements)) {
      if (!acceptsMode(slot, audience.mode)) continue;
      const { startsAt, endsAt } = placementWindow(campaign, slot);
      if (startsAt >= endsAt) continue;
      if (!previewId) {
        if (startsAt > now) nextAt = Math.min(nextAt, startsAt);
        if (endsAt > now) nextAt = Math.min(nextAt, endsAt);
        if (now < startsAt || now >= endsAt) continue;
      }
      const priority = slot.priority ?? 0;
      const previous = chosen.get(placement);
      if (previous && (previous.slot.priority ?? 0) >= priority) continue;
      chosen.set(placement, { campaign, slot, placement, startsAt, endsAt });
    }
  }
  return { chosen, nextAt };
}

function placementCopy(campaign: Campaign, locale: string): Record<string, string> {
  const config = campaign.copy;
  if (!config) return {};
  const locales = Object.keys(config.messages);
  const best = negotiateLocale(locale, locales);
  const sameLanguage = negotiateLocale(
    locale,
    locales.filter((tag) => tag !== best),
  );
  return {
    ...config.messages[config.default],
    ...(sameLanguage && config.messages[sameLanguage]),
    ...(best && config.messages[best]),
  };
}

function countdownEnd(candidate: Candidate, now: number) {
  const { campaign, endsAt } = candidate;
  const countdown = campaign.countdown;
  if (!countdown) return;
  if (countdown.mode === "until-end") return endsAt;
  const anchor = Date.parse(countdown.anchor);
  const cycle = campaignCycleMs(countdown.cycle);
  const until = anchor + (Math.max(0, Math.floor((now - anchor) / cycle)) + 1) * cycle;
  return countdown.capAtEnd || !Number.isFinite(new Date(until).getTime())
    ? Math.min(until, endsAt)
    : until;
}

export function projectPlacement(
  candidate: Candidate,
  locale: string,
  now: number,
): CampaignPlacement {
  const { campaign, slot, placement, startsAt, endsAt } = candidate;
  const deadline = countdownEnd(candidate, now);
  return {
    campaignId: campaign.id,
    placement,
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
    copy: placementCopy(campaign, locale),
    ...(deadline !== undefined && { countdownEndsAt: new Date(deadline).toISOString() }),
    ...(slot.media && { media: slot.media }),
    ...(slot.cta && "kind" in slot.cta && { cta: slot.cta }),
  };
}
