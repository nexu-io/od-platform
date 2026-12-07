import { isInAppPath } from "@opendesignai/contracts";

const medium = {
  openmotion_bf_banner: "banner",
  openmotion_bf_hero: "hero",
  openmotion_bf_hub: "model_hub",
  openmotion_header_pricing: "header",
  openmotion_onetap: "onetap",
} as const;

const pricingPaths = new Map([["zh", "/zh/pricing"]]);
const publicPricingPaths = ["/pricing", "/plans", "/zh/pricing"];
const consolePaths = ["/dashboard", "/cloud/dashboard"];
const forwardedUtmKeys = ["utm_content", "utm_term"];
const modalControlKeys = new Set(
  `billing checkout plan interval workspaceId cloud_console_base
od_origin od_entry_id od_entry_source od_entry_at od_conversion_source od_device_id od_placement_id od_campaign_id
auth_token token access_token id_token code state od_auth od_flow od_flow_at redirect return_to email
od_bf_seen bf_modal_preview bf_modal_variant od_campaign_preview
targetPath requireAuth expectedAppUserId expectedSession unavailable reauth`.split(/\s+/u),
);

function matchesPath(path: string, prefixes: string[]) {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function isConsoleHandoffPath(path: string) {
  return matchesPath(path, consolePaths);
}

export function isPublicPricingPath(path: string) {
  return matchesPath(path, publicPricingPaths);
}

function localizedPricingPath(locale: string) {
  return pricingPaths.get(locale.toLowerCase().split(/[-_]/u)[0] ?? "") ?? "/pricing";
}

export function isDefaultPricingUrl(url: URL) {
  return /^\/pricing\/?$/u.test(url.pathname) && !url.search && !url.hash;
}

export function productCampaignPricingUrl(url: URL, locale: string) {
  if (isDefaultPricingUrl(url)) url.pathname = `${localizedPricingPath(locale)}/`;
  return url;
}

function isHandoffPath(path: string) {
  return isPublicPricingPath(path) || isConsoleHandoffPath(path);
}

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

export function pricingMode() {
  if (desktopHost()) return "desktop";
  return window.parent === window ? "web" : "embedded";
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
  modalSource?: URL | undefined;
}) {
  const { pricing, authHandoff, locale, trackingProduct, source, expectedAppUserId, attribution } =
    options;
  const url = pricing instanceof URL ? new URL(pricing) : billingUrl(pricing, location.origin);
  if (!url) return;
  const localizedPath = localizedPricingPath(locale);
  const localize = !options.explicit && /^\/pricing\/?$/u.test(url.pathname);
  const localAlias =
    !options.explicit && url.origin === location.origin && !isHandoffPath(url.pathname);
  const path = localize || localAlias ? localizedPath : url.pathname;
  if (!options.explicit) {
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    if (localize) url.pathname = `${localizedPath}/`;
  }
  const params = new URLSearchParams({
    od_origin: trackingProduct,
    od_entry_source: attribution?.entrySource ?? "openmotion_manage_subscription",
    od_entry_id: options.entryId ?? crypto.randomUUID(),
    od_entry_at: (options.at ?? new Date()).toISOString(),
    utm_source: trackingProduct,
    utm_medium: attribution?.medium ?? medium[source],
    ...(attribution?.utmCampaign && { utm_campaign: attribution.utmCampaign }),
  });
  const attributionKeys = [...params.keys(), "utm_campaign"];
  if (options.modalSource) {
    const current = options.modalSource;
    const owned = new Set([...attributionKeys, ...url.searchParams.keys(), ...modalControlKeys]);
    for (const [key, value] of current.searchParams) {
      if (!owned.has(key)) params.append(key, value);
    }
    for (const [key, value] of Object.entries({
      od_bf_source_origin: current.origin,
      od_bf_source_path: current.pathname,
      od_bf_placement: "black_friday_modal",
    })) {
      url.searchParams.delete(key);
      params.set(key, value);
    }
  }
  for (const key of attributionKeys) url.searchParams.delete(key);
  if (
    authHandoff &&
    !desktopHost() &&
    isHandoffPath(path) &&
    !url.hash &&
    [...url.searchParams.keys()].every((key) => key === "billing" || forwardedUtmKeys.includes(key))
  ) {
    const targetPath = path.replace(/^\/cloud(?=\/dashboard(?:\/|$))/u, "");
    const forwardedUtm = new URLSearchParams();
    for (const key of forwardedUtmKeys) {
      const value = url.searchParams.get(key);
      if (value !== null) forwardedUtm.set(key, value);
      url.searchParams.delete(key);
    }
    return `${authHandoff}?${new URLSearchParams([
      ...Object.entries({
        targetPath: `${targetPath}${url.search}`,
        ...(options.requireAuth && {
          requireAuth: "1",
          ...(expectedAppUserId && { expectedAppUserId }),
        }),
      }),
      ...params,
      ...forwardedUtm,
    ])}`;
  }
  for (const [key, value] of params) url.searchParams.append(key, value);
  return url.href;
}

export function openPricing(href: string) {
  if (pricingMode() === "web") location.assign(href);
  else window.open(href, "_blank", "noopener,noreferrer");
}

export function reservePricingWindow() {
  let popup: Window | null = null;
  try {
    popup = window.open("about:blank", "_blank");
    if (!popup) return;
    popup.opener = null;
  } catch {
    popup?.close();
    return;
  }
  return {
    closed: () => popup.closed,
    open(href: string) {
      const link = popup.document.createElement("a");
      link.href = new URL(href, location.origin).href;
      link.rel = "noreferrer";
      popup.document.body.append(link);
      link.click();
    },
    close: () => popup.close(),
  };
}
