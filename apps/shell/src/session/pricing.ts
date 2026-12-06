const medium = {
  openmotion_bf_banner: "banner",
  openmotion_bf_hero: "hero",
  openmotion_bf_hub: "model_hub",
  openmotion_header_pricing: "header",
  openmotion_onetap: "onetap",
} as const;

const pricingPaths = new Map([["zh", "/zh/pricing"]]);

export function campaignPricingHref(options: {
  pricing: string | undefined;
  authHandoff: string | undefined;
  locale: string;
  trackingProduct: string;
  source: keyof typeof medium;
  expectedAppUserId?: string;
  entryId?: string;
  at?: Date;
}) {
  const { pricing, authHandoff, locale, trackingProduct, source, expectedAppUserId } = options;
  if (!pricing || !URL.canParse(pricing, location.origin)) return;
  const url = new URL(pricing, location.origin);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  const language = locale.toLowerCase().split(/[-_]/u)[0] ?? "";
  const targetPath = pricingPaths.get(language) ?? "/pricing";
  if (url.pathname === "/pricing/") url.pathname = `${targetPath}/`;
  const params = {
    od_origin: trackingProduct,
    od_entry_source: "openmotion_manage_subscription",
    od_entry_id: options.entryId ?? crypto.randomUUID(),
    od_entry_at: (options.at ?? new Date()).toISOString(),
    utm_source: trackingProduct,
    utm_medium: medium[source],
  };
  if (authHandoff) {
    return `${authHandoff}?${new URLSearchParams({
      targetPath,
      requireAuth: "1",
      ...(expectedAppUserId && { expectedAppUserId }),
      ...params,
    })}`;
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

export function openPricing(href: string) {
  if (window.parent === window) location.assign(href);
  else window.open(href, "_blank", "noopener,noreferrer");
}
