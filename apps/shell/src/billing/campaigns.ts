import type { UpgradeAttribution } from "@opendesignai/contracts";
import {
  acceptsMode,
  matchesAudience,
  placementWindow,
  type CampaignAudience,
} from "../campaigns/selection.ts";
import { createCampaignSource } from "../campaigns/source.ts";
import type { PricingAttribution } from "../session/pricing.ts";

export function createCampaignAttribution(source = createCampaignSource()) {
  function resolve(
    at: Date,
    product: string | undefined,
    attribution?: Pick<UpgradeAttribution, "campaignId" | "placement">,
    context?: Omit<CampaignAudience, "product">,
  ):
    | (PricingAttribution & { campaignId: string; placement?: string; destination?: string })
    | undefined {
    const now = source.now(at.getTime());
    const { campaignId, placement } = attribution ?? {};
    const audience = context && { ...context, product };
    const candidates = source.read().flatMap((campaign) => {
      if (
        (campaignId && campaign.id !== campaignId) ||
        !matchesAudience(campaign, product, audience)
      )
        return [];
      const slot =
        placement && Object.hasOwn(campaign.placements, placement)
          ? campaign.placements[placement]
          : undefined;
      if ((placement && !slot) || !acceptsMode(slot, context?.mode)) return [];
      const { startsAt, endsAt } = placementWindow(campaign, slot);
      if (now < startsAt || now >= endsAt) return [];
      return [{ campaign, slot }];
    });
    const selected = candidates.toSorted(
      (a, b) => (b.slot?.priority ?? 0) - (a.slot?.priority ?? 0),
    )[0];
    if (!selected) return;
    const { campaign, slot } = selected;
    return {
      ...(slot?.cta && "kind" in slot.cta && { destination: slot.cta.kind }),
      campaignId: campaign.id,
      ...campaign.attribution,
      ...(slot?.cta && { medium: slot.cta.medium }),
      ...(placement && { placement }),
    };
  }

  return { refresh: source.refresh, resolve };
}
