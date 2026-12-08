import data from "../../../../registry/pricing-compatibility.json" with { type: "json" };

type Hook = { source?: string; placement: string; normalizePlacement?: boolean };
const hooks = new Map<string, Hook>(Object.entries(data.hooks));
const media = new Map<string, string>(Object.entries(data.media));
const variants = new Map(Object.entries(data.legacyCampaignHooks.variants));
const placements = new Map(Object.entries(data.legacyCampaignHooks.placements));

// @temporary legacy-pricing-attribution
export const pricingCompatibility = {
  entrySource: data.entrySource,
  modal: data.modal,
  medium(source: string) {
    return media.get(source) ?? source;
  },
  source(hook?: string) {
    return hooks.get(hook ?? "")?.source ?? "header";
  },
  placement(hook: string | undefined, requested: string | undefined, product: string | undefined) {
    const mapping = hooks.get(hook ?? "");
    const fallback = mapping?.placement.replace("{product}", product ?? "");
    return mapping?.normalizePlacement && requested === hook ? fallback : (requested ?? fallback);
  },
  hostedModal(placement: string | undefined, product?: string) {
    return placement === data.modal.hostedPlacement.replace("{product}", product ?? "");
  },
  campaignHook(placement: string, variant?: string) {
    return (
      placements.get(placement) ?? variants.get(variant ?? "") ?? data.legacyCampaignHooks.default
    );
  },
};
