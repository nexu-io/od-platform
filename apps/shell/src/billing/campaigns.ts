import {
  isPlainObject,
  type SessionAccount,
  type UpgradeAttribution,
} from "@opendesignai/contracts";
import { readResponse, requestService } from "../service.ts";
import type { PricingAttribution, pricingMode } from "../session/pricing.ts";

type AudienceContext = {
  path: string;
  mode: ReturnType<typeof pricingMode>;
  state: SessionAccount["state"];
};

type Placement = {
  medium?: string;
  startsAt?: number;
  endsAt?: number;
  priority: number;
  excludeModes: string[];
};

type Campaign = {
  id: string;
  startsAt: number;
  endsAt: number;
  products: string[];
  paths: string[];
  modes: string[];
  signedIn?: string | undefined;
  entrySource?: string;
  utmCampaign?: string;
  placements: Map<string, Placement>;
};

const code = /^[A-Za-z0-9_.:-]{1,128}$/u;
const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN);
const identifier = (value: unknown) =>
  typeof value === "string" && code.test(value) ? value : undefined;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function signInState(value: unknown) {
  if (value === true) return "signed-in";
  if (value === false) return "signed-out";
  if (typeof value === "string" && value !== "any") return value;
}

function parsePlacement(raw: unknown): Placement | undefined {
  if (!isPlainObject(raw)) return;
  const medium = isPlainObject(raw.cta) ? identifier(raw.cta.medium) : undefined;
  const startsAt = time(raw.startsAt);
  const endsAt = time(raw.endsAt);
  return {
    ...(medium && { medium }),
    ...(Number.isFinite(startsAt) && { startsAt }),
    ...(Number.isFinite(endsAt) && { endsAt }),
    priority: typeof raw.priority === "number" ? raw.priority : 0,
    excludeModes: strings(raw.excludeModes),
  };
}

function parseCampaign(raw: unknown): Campaign | undefined {
  if (!isPlainObject(raw) || !isPlainObject(raw.window) || !isPlainObject(raw.attribution)) return;
  const id = identifier(raw.id);
  const startsAt = time(raw.window.startsAt);
  const endsAt = time(raw.window.endsAt);
  if (!id || !Number.isFinite(startsAt) || !Number.isFinite(endsAt) || startsAt >= endsAt) return;
  const placements = new Map<string, Placement>();
  if (isPlainObject(raw.placements)) {
    for (const [name, value] of Object.entries(raw.placements)) {
      const placement = parsePlacement(value);
      if (placement) placements.set(name, placement);
    }
  }
  const audience = isPlainObject(raw.audience) ? raw.audience : {};
  const entrySource = identifier(raw.attribution.entrySource);
  const utmCampaign = identifier(raw.attribution.utmCampaign);
  return {
    id,
    startsAt,
    endsAt,
    products: strings(audience.products),
    paths: strings(audience.paths).map((path) => path.replace(/\/+$/u, "")),
    modes: strings(audience.modes),
    signedIn: signInState(audience.signedIn),
    placements,
    ...(entrySource && { entrySource }),
    ...(utmCampaign && { utmCampaign }),
  };
}

function matchesAudience(campaign: Campaign, product?: string, context?: AudienceContext) {
  return (
    (!campaign.products.length || (product !== undefined && campaign.products.includes(product))) &&
    (!campaign.paths.length ||
      (context !== undefined &&
        campaign.paths.some(
          (path) => context.path === path || context.path.startsWith(`${path}/`),
        ))) &&
    (!campaign.modes.length || (context !== undefined && campaign.modes.includes(context.mode))) &&
    (campaign.signedIn === undefined || context?.state === campaign.signedIn)
  );
}

export function createCampaignAttribution() {
  let campaigns: Campaign[] = [];
  let skew = 0;
  let lastChecked = -Infinity;
  let pending: Promise<void> | undefined;

  function refresh() {
    if (pending || Date.now() - lastChecked < 60_000) return pending;
    lastChecked = Date.now();
    pending = (async () => {
      const response = await requestService("/__od/campaigns");
      if (!response?.ok) return;
      const raw = await readResponse(response);
      if (!isPlainObject(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.campaigns)) return;
      const next = raw.campaigns.map(parseCampaign);
      if (next.some((campaign) => !campaign)) return;
      campaigns = next.filter((campaign) => campaign !== undefined);
      const serverTime = time(raw.serverTime ?? response.headers.get("Date"));
      skew = Number.isFinite(serverTime) ? serverTime - Date.now() : 0;
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  }

  function resolve(
    at: Date,
    product: string | undefined,
    attribution?: Pick<UpgradeAttribution, "campaignId" | "placement">,
    context?: AudienceContext,
  ): (PricingAttribution & { campaignId: string; placement?: string }) | undefined {
    const now = at.getTime() + skew;
    const { campaignId, placement } = attribution ?? {};
    const candidates = campaigns.flatMap((campaign) => {
      if (
        (campaignId && campaign.id !== campaignId) ||
        !matchesAudience(campaign, product, context) ||
        now < campaign.startsAt ||
        now >= campaign.endsAt
      )
        return [];
      const slot = placement ? campaign.placements.get(placement) : undefined;
      if (
        placement &&
        (!slot ||
          now < (slot.startsAt ?? -Infinity) ||
          now >= (slot.endsAt ?? Infinity) ||
          (slot.excludeModes.length && (!context || slot.excludeModes.includes(context.mode))))
      )
        return [];
      return [{ campaign, slot }];
    });
    const selected = candidates.toSorted(
      (a, b) => (b.slot?.priority ?? 0) - (a.slot?.priority ?? 0),
    )[0];
    if (!selected) return;
    const { campaign, slot } = selected;
    return {
      campaignId: campaign.id,
      ...(campaign.entrySource && { entrySource: campaign.entrySource }),
      ...(campaign.utmCampaign && { utmCampaign: campaign.utmCampaign }),
      ...(slot?.medium && { medium: slot.medium }),
      ...(placement && { placement }),
    };
  }

  return { refresh, resolve };
}
