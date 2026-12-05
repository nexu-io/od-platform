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

function matchesPath(path: string, prefixes: string[]) {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function isConsoleHandoffPath(path: string) {
  return matchesPath(path, consolePaths);
}

function isHandoffPath(path: string) {
  return matchesPath(path, publicPricingPaths) || isConsoleHandoffPath(path);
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
}) {
  const { pricing, authHandoff, locale, trackingProduct, source, expectedAppUserId, attribution } =
    options;
  const url = pricing instanceof URL ? new URL(pricing) : billingUrl(pricing, location.origin);
  if (!url) return;
  const language = locale.toLowerCase().split(/[-_]/u)[0] ?? "";
  const localizedPath = pricingPaths.get(language) ?? "/pricing";
  const localize = !options.explicit && /^\/pricing\/?$/u.test(url.pathname);
  const localAlias =
    !options.explicit && url.origin === location.origin && !isHandoffPath(url.pathname);
  const path = localize || localAlias ? localizedPath : url.pathname;
  if (!options.explicit) {
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    if (localize) url.pathname = `${localizedPath}/`;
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
  if (
    authHandoff &&
    !desktopHost() &&
    isHandoffPath(path) &&
    !url.hash &&
    [...url.searchParams.keys()].every((key) => key === "billing" || forwardedUtmKeys.includes(key))
  ) {
    const forwardedUtm = new URLSearchParams();
    for (const key of forwardedUtmKeys) {
      const value = url.searchParams.get(key);
      if (value !== null) forwardedUtm.set(key, value);
      url.searchParams.delete(key);
    }
    return `${authHandoff}?${new URLSearchParams({
      targetPath: `${path}${url.search}`,
      ...(options.requireAuth && {
        requireAuth: "1",
        ...(expectedAppUserId && { expectedAppUserId }),
      }),
      ...params,
      ...Object.fromEntries(forwardedUtm),
    })}`;
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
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
