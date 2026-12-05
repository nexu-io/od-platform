import {
  hostErr,
  hostOk,
  isInAppPath,
  isPlainObject,
  provideCapability,
  type BillingSummary,
  type CheckoutRequest,
  type TrackEvent,
  type UpgradeRequest,
} from "@opendesignai/contracts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";
import { billingUrl, campaignPricingHref, openPricing } from "../session/pricing.ts";
import type { createSession } from "../session/session.ts";
import type { createPersistence } from "../storage/persistence.ts";
import type { createCampaignAttribution } from "./campaigns.ts";
import { checkoutReturn } from "./checkout-return.ts";
import { billingEvent, entitlementFields } from "./telemetry.ts";

type Product = { name?: string; trackingProduct: string };
type Upgrade = { request: UpgradeRequest; product: Product; entryId: string };
type Options = {
  service: string | undefined;
  links: Readonly<Record<string, string>>;
  locale: string;
  session: ReturnType<typeof createSession>;
  storage: ReturnType<typeof createPersistence>["shell"];
  campaigns: ReturnType<typeof createCampaignAttribution>;
  homeProduct(): Product;
  track(product: string, event: TrackEvent): void;
  catalogChanged(): void;
  summaryChanged(summary: BillingSummary): void;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const entryIdFor = (id: string | undefined) => (id && uuid.test(id) ? id : crypto.randomUUID());
const optionalString = (value: unknown) => value === undefined || typeof value === "string";
const placementSources = new Map<
  string,
  "openmotion_bf_banner" | "openmotion_bf_hero" | "openmotion_bf_hub"
>([
  ["bf_banner", "openmotion_bf_banner"],
  ["bf_hero", "openmotion_bf_hero"],
  ["bf_hub", "openmotion_bf_hub"],
]);
const placements = new Map<string, string>([
  ["bf_banner", "shell.banner"],
  ["bf_modal_image", "shell.modal"],
  ["bf_modal_discount", "shell.modal"],
]);

export function billingStatus(configured: boolean) {
  return configured
    ? {}
    : ({ status: "degraded", reason: "The billing service is not configured" } as const);
}

function validRequest(request: CheckoutRequest) {
  const { hookId, entryId, attribution } = request;
  return (
    optionalString(hookId) &&
    optionalString(entryId) &&
    (attribution === undefined ||
      (isPlainObject(attribution) && Object.values(attribution).every(optionalString)))
  );
}

export function createBilling(options: Options) {
  const { session, links, campaigns, locale } = options;
  const resolutionCap = serviceEndpoint(options.service, "account/resolution-cap");
  const listeners = new Set<() => void>();
  let upgrade: Upgrade | null = null;

  async function summary(refresh?: boolean) {
    await session.getAccount(refresh);
    return session.snapshot().billing;
  }

  const checkout = checkoutReturn({
    storage: options.storage,
    async summary() {
      const before = session.snapshot().billing;
      const refreshed = await summary(true);
      if (JSON.stringify(before) === JSON.stringify(refreshed)) options.summaryChanged(refreshed);
      return refreshed;
    },
    catalogChanged: options.catalogChanged,
    track: options.track,
  });

  function attribution(request: CheckoutRequest, product: Product, at: Date) {
    const placementByHook =
      request.hookId === "bf_hero"
        ? `${product.name}:explore.hero`
        : request.hookId === "bf_hub"
          ? `${product.name}:modelHub.promo`
          : placements.get(request.hookId ?? "");
    const placement = request.attribution?.placement ?? placementByHook;
    const campaignId = request.attribution?.campaignId;
    return campaigns.resolve(at, product.name, {
      ...(campaignId && { campaignId }),
      ...(placement && { placement }),
    });
  }

  function launch(
    request: CheckoutRequest,
    product: Product,
    entryId: string,
    fromUpgrade = false,
  ) {
    const { origin } = location;
    const pricing = billingUrl(links.pricing, origin);
    const consoleUrl = billingUrl(links.billingConsole, origin);
    const explicit = request.url !== undefined || !pricing;
    const url =
      request.url === undefined
        ? (pricing ?? consoleUrl)
        : typeof request.url === "string" && billingUrl(request.url, origin);
    if (
      request.url !== undefined &&
      (!url || ![pricing?.origin, consoleUrl?.origin].includes(url.origin))
    ) {
      return hostErr(
        "POLICY_DENIED",
        "The checkout URL does not belong to a configured billing origin",
      );
    }
    if (!url) return hostOk({ opened: false });
    const view = session.snapshot();
    const requireAuth =
      view.account.state === "signed-in" || view.account.state === "reauth-required";
    const handoffOrigin =
      url.pathname.startsWith("/cloud/dashboard") || url.pathname.startsWith("/dashboard")
        ? consoleUrl?.origin
        : pricing?.origin;
    const at = new Date();
    const campaign = attribution(request, product, at);
    const href = campaignPricingHref({
      pricing: url,
      authHandoff: url.origin === handoffOrigin ? session.billingHandoff() : undefined,
      locale,
      source: placementSources.get(request.hookId ?? "") ?? "openmotion_header_pricing",
      trackingProduct: product.trackingProduct,
      requireAuth,
      ...(requireAuth && view.appUserId && { expectedAppUserId: view.appUserId }),
      entryId,
      at,
      attribution: campaign,
      explicit,
    });
    if (!href) return hostOk({ opened: false });
    const fields = entitlementFields(
      request.hookId,
      entryId,
      request.attribution,
      campaign?.campaignId,
      campaign?.placement,
    );
    if (!fromUpgrade)
      options.track(
        product.trackingProduct,
        billingEvent(
          "ui_click",
          { page_name: "studio", area: "header", element: "open_pricing" },
          fields,
        ),
      );
    checkout.remember({ at: at.getTime(), product: product.trackingProduct, fields });
    try {
      openPricing(href);
    } catch (error) {
      checkout.discard();
      throw error;
    }
    return hostOk({ opened: true });
  }

  function openCheckout(request: CheckoutRequest, product = options.homeProduct()) {
    if (!validRequest(request)) return hostErr("INVALID_PARAMS", "Invalid checkout attribution");
    void campaigns.refresh();
    return launch(request, product, entryIdFor(request.entryId));
  }

  function setUpgrade(next: Upgrade | null) {
    upgrade = next;
    for (const listener of listeners) listener();
  }

  function trackUpgrade(event: string, element: string, current: Upgrade) {
    const { request, product, entryId } = current;
    const campaign = attribution(request, product, new Date());
    options.track(
      product.trackingProduct,
      billingEvent(
        event,
        {
          page_name: "studio",
          area: "entitlement_modal",
          element,
        },
        entitlementFields(
          request.hookId,
          entryId,
          request.attribution,
          campaign?.campaignId,
          campaign?.placement,
        ),
      ),
    );
  }

  function openUpgrade(request: UpgradeRequest, product = options.homeProduct()) {
    if (
      !validRequest(request) ||
      (request.mode !== "guest" && request.mode !== "upgrade") ||
      typeof request.hookId !== "string" ||
      !request.hookId.trim() ||
      !optionalString(request.triggerLabel) ||
      (request.returnTo !== undefined && !isInAppPath(request.returnTo))
    )
      return hostErr("INVALID_PARAMS", "Expected a mode, hook id and optional in-app return path");
    const canOpen =
      request.mode === "guest" ? session.canSignIn : Boolean(links.pricing || links.billingConsole);
    if (!canOpen) return hostOk({ opened: false });
    void campaigns.refresh();
    const current = { request, product, entryId: entryIdFor(request.entryId) };
    setUpgrade(current);
    trackUpgrade("surface_view", "modal", current);
    return hostOk({ opened: true });
  }

  return {
    start: checkout.start,
    openCheckout,
    openUpgrade,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => upgrade,
    dismiss() {
      if (upgrade) trackUpgrade("ui_click", "close_detail", upgrade);
      setUpgrade(null);
    },
    accept() {
      if (!upgrade) return;
      const { request, product, entryId } = upgrade;
      if (request.mode === "guest") {
        trackUpgrade("ui_click", "sign_in", upgrade);
        session.requestSignIn({
          hookId: request.hookId,
          entryId,
          ...(request.returnTo && { returnTo: request.returnTo }),
        });
      } else {
        trackUpgrade("ui_click", "view_plans", upgrade);
        launch(request, product, entryId, true);
      }
      setUpgrade(null);
    },
    provider(product: Product, active: () => boolean) {
      return provideCapability(
        "billing@1",
        {
          async getSummary({ refresh }) {
            if (refresh !== undefined && typeof refresh !== "boolean")
              return hostErr("INVALID_PARAMS", "refresh must be a boolean");
            return hostOk(await summary(refresh));
          },
          async getResolutionCap({ modelId }, { signal }) {
            if (modelId !== undefined && (typeof modelId !== "string" || !modelId.trim()))
              return hostErr("INVALID_PARAMS", "modelId must be a non-empty string");
            const suffix = modelId === undefined ? "" : `?${new URLSearchParams({ modelId })}`;
            const response = await requestService(resolutionCap && resolutionCap + suffix, {
              signal: signal ?? null,
            });
            const raw = response?.ok ? await readResponse(response) : null;
            const cap = isPlainObject(raw) ? raw.cap : null;
            return hostOk({ cap: cap === "1K" || cap === "2K" || cap === "4K" ? cap : null });
          },
          openUpgrade: (request) =>
            active() ? openUpgrade(request, product) : hostOk({ opened: false }),
          openCheckout: (request) =>
            active() ? openCheckout(request, product) : hostOk({ opened: false }),
        },
        billingStatus(session.configured),
      );
    },
  };
}
