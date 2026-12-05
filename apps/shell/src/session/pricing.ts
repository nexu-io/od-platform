import { isInAppPath } from "@opendesignai/contracts";

const medium = {
  openmotion_bf_banner: "banner",
  openmotion_bf_hero: "hero",
  openmotion_bf_hub: "model_hub",
  openmotion_header_pricing: "header",
  openmotion_onetap: "onetap",
} as const;

const pricingPaths = new Map([["zh", "/zh/pricing"]]);
const handoffPaths = new Set([
  "/pricing",
  "/zh/pricing",
  "/plans",
  "/dashboard",
  "/cloud/dashboard",
]);

export type PricingAttribution = {
  entrySource?: string;
  medium?: string;
  utmCampaign?: string;
};

export function billingUrl(value: string | undefined, origin: string): URL | undefined {
  if (!value || /[\s\\]/u.test(value)) return;
  if (isInAppPath(value)) return new URL(value, origin);
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol === "https:" && !url.username && !url.password) return url;
}

function desktopHost() {
  const host = Reflect.get(window, "__OPENMOTION_HOST__") as unknown;
  return (
    typeof host === "object" &&
    host !== null &&
    ["info", "capabilities", "invoke", "subscribe"].every(
      (key) => typeof (host as Record<string, unknown>)[key] === "function",
    )
  );
}

export function campaignPricingHref(options: {
  pricing: string | URL | undefined;
  authHandoff: string | undefined;
  locale: string;
  trackingProduct: string;
  source: keyof typeof medium;
  requireAuth?: boolean;
  expectedAppUserId?: string;
  entryId?: string;
  at?: Date;
  attribution?: PricingAttribution | undefined;
  explicit?: boolean;
}) {
  const { pricing, authHandoff, locale, trackingProduct, source, expectedAppUserId, attribution } =
    options;
  const url = pricing instanceof URL ? new URL(pricing) : billingUrl(pricing, location.origin);
  if (!url) return;
  const language = locale.toLowerCase().split(/[-_]/u)[0] ?? "";
  const localizedPath = pricingPaths.get(language) ?? "/pricing";
  if (!options.explicit) {
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    if (url.pathname === "/pricing/") url.pathname = `${localizedPath}/`;
  }
  const params = {
    od_origin: trackingProduct,
    od_entry_source: attribution?.entrySource ?? "openmotion_manage_subscription",
    od_entry_id: options.entryId ?? crypto.randomUUID(),
    od_entry_at: (options.at ?? new Date()).toISOString(),
    utm_source: trackingProduct,
    utm_medium: attribution?.medium ?? medium[source],
    ...(attribution?.utmCampaign && { utm_campaign: attribution.utmCampaign }),
  };
  for (const key of [...Object.keys(params), "utm_campaign"]) url.searchParams.delete(key);
  const path = options.explicit ? url.pathname.replace(/\/+$/u, "") : localizedPath;
  if (
    authHandoff &&
    !desktopHost() &&
    handoffPaths.has(path) &&
    !url.hash &&
    [...url.searchParams.keys()].every((key) => key === "billing")
  ) {
    return `${authHandoff}?${new URLSearchParams({
      targetPath: `${path}${url.search}`,
      ...(options.requireAuth && {
        requireAuth: "1",
        ...(expectedAppUserId && { expectedAppUserId }),
      }),
      ...params,
    })}`;
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

export function openPricing(href: string) {
  if (window.parent === window && !desktopHost()) location.assign(href);
  else window.open(href, "_blank", "noopener,noreferrer");
}
