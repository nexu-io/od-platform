import type { StudioApp } from "../../../../registry/studio.ts";
import { billingOwner, studioCheckout } from "./studio.ts";
import { gameSubscription } from "../../../../registry/ogsd-game.ts";
import { GAME_PRODUCT } from "../../../../registry/game-routing.ts";
import {
  hostErr,
  hostOk,
  isInAppPath,
  isPlainObject,
  provideCapability,
  type BillingSummary,
  type CheckoutRequest,
  type SessionAccount,
  type TrackEvent,
  type UpgradeRequest,
} from "@opendesignai/contracts";
import { openDesktopPricing, type DesktopHost } from "../desktop/host.ts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";
import {
  billingUrl,
  campaignPricingHref,
  isConsoleHandoffPath,
  isDefaultPricingUrl,
  isPublicPricingPath,
  pricingMode,
  reservePricingWindow,
} from "../session/pricing.ts";
import type { createSession } from "../session/session.ts";
import type { createPersistence } from "../storage/persistence.ts";
import type { createCampaignAttribution } from "./campaigns.ts";
import { checkoutReturn } from "./checkout-return.ts";
import { bindGamePricing, createGameBilling } from "./game.ts";
import { billingStatus } from "./summary.ts";
import { billingEvent, entitlementFields } from "./telemetry.ts";

type Product = { name?: string; trackingProduct: string };
type Upgrade = {
  owner: string | undefined;
  request: UpgradeRequest;
  product: Product;
  entryId: string;
};
type Options = {
  studio?: StudioApp | undefined;
  ogsdGame?: boolean | undefined;
  pairedGame?: boolean | undefined;
  exitToBilling?(onNavigated?: () => void): void;
  desktop?: DesktopHost | undefined;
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
const placements = new Map<string, string>([
  ["bf_banner", "shell.banner"],
  ["bf_modal_image", "shell.modal"],
  ["bf_modal_discount", "shell.modal"],
]);

function pricingSource(hookId: string | undefined) {
  return hookId === "bf_banner" || hookId === "bf_hero" || hookId === "bf_hub"
    ? hookId
    : "header_pricing";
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

function checkoutScope(account: SessionAccount) {
  if (account.state !== "signed-in" || !account.user?.id || !account.workspace?.id) return;
  return { accountId: account.user.id, workspaceId: account.workspace.id };
}

function detachedPricing(product: Product, mode: ReturnType<typeof pricingMode>) {
  return mode !== "web" || product.name === GAME_PRODUCT;
}

function selection(request: CheckoutRequest, product: Product) {
  const placementByHook =
    request.hookId === "bf_hero"
      ? `${product.name}:explore.hero`
      : request.hookId === "bf_hub"
        ? `${product.name}:modelHub.promo`
        : placements.get(request.hookId ?? "");
  const requestedPlacement = request.attribution?.placement;
  const placement =
    request.hookId === "studio_free_gate" &&
    (requestedPlacement === undefined || requestedPlacement === request.hookId)
      ? `${product.name}:studio.upgrade`
      : (requestedPlacement ?? placementByHook);
  const campaignId = request.attribution?.campaignId;
  return { ...(campaignId && { campaignId }), ...(placement && { placement }) };
}

function upgradeEvent(
  event: "ui_click" | "surface_view",
  element: string,
  fields: Record<string, unknown>,
) {
  return billingEvent(event, { page_name: "studio", area: "entitlement_modal", element }, fields);
}

export function createBilling(options: Options) {
  const { session, links, campaigns, desktop } = options;
  const resolutionCap = serviceEndpoint(
    options.ogsdGame ? undefined : options.service,
    "account/resolution-cap",
  );
  const listeners = new Set<() => void>();
  let upgrade: Upgrade | null = null;
  let lastFocus = -Infinity;

  const game = options.ogsdGame
    ? createGameBilling(session, options.service, options.pairedGame)
    : undefined;

  async function summary(refresh?: boolean) {
    await session.getAccount(refresh);
    if (game) return (await game.read(refresh)).billing;
    return session.snapshot().billing;
  }

  const checkout = checkoutReturn({
    storage: options.storage,
    currentScope: () => checkoutScope(session.snapshot().account),
    async summary() {
      const before = session.snapshot().billing;
      const aborted = session.abortedReads();
      const billing = await summary(true);
      const { busy } = session.snapshot();
      if (busy || session.abortedReads() !== aborted) return;
      return {
        billing,
        unchanged: !!options.ogsdGame || JSON.stringify(before) === JSON.stringify(billing),
      };
    },
    summaryChanged: options.summaryChanged,
    catalogChanged: options.catalogChanged,
    track: options.track,
  });

  function rememberCheckout(entry: Parameters<typeof checkout.remember>[0]) {
    lastFocus = -Infinity;
    checkout.remember(entry);
  }

  function pricingHref(
    target: URL,
    account: ReturnType<typeof session.snapshot>,
    handoff: string | undefined,
    attribution: Omit<
      Parameters<typeof campaignPricingHref>[0],
      "pricing" | "authHandoff" | "locale"
    >,
  ) {
    const requireAuth =
      account.account.state === "signed-in" || account.account.state === "reauth-required";
    return campaignPricingHref({
      ...attribution,
      desktop: Boolean(desktop),
      pricing: target,
      authHandoff: handoff,
      locale: options.locale,
      requireAuth,
      ...(requireAuth && account.appUserId && { expectedAppUserId: account.appUserId }),
    });
  }

  function headerPricingLink(
    product: Product,
    entryId: string,
    badge?: { campaignId: string; placement: string },
  ) {
    const target = billingUrl(links.pricing, location.origin);
    if (!target) return;
    const publicPricing = isPublicPricingPath(target.pathname);
    if (links.pricing?.startsWith("/") && !publicPricing) return;
    const at = new Date();
    const account = session.snapshot();
    const attribution =
      badge &&
      campaigns.resolve(at, product.name, badge, {
        path: location.pathname,
        mode: pricingMode(Boolean(desktop)),
        state: account.account.state,
      });
    const href = pricingHref(
      target,
      account,
      options.studio ? undefined : session.billingHandoff(),
      {
        source: "header_pricing",
        trackingProduct: product.trackingProduct,
        entryId,
        at,
        attribution,
        explicit: !publicPricing || Boolean(target.search || target.hash),
      },
    );
    if (!href) return;
    return {
      href,
      detached: detachedPricing(product, pricingMode(Boolean(desktop))),
      click(page: "explore" | "studio", method: "keyboard" | "pointer") {
        const { billing } = account;
        const hookId = "header_pricing";
        return {
          event: billingEvent(
            "ui_click",
            { page_name: page, area: "header", element: "open_pricing" },
            {
              hook_id: hookId,
              entry_id: entryId,
              interaction_method: method,
              campaign_id: attribution?.campaignId,
            },
          ),
          remember() {
            rememberCheckout({
              at: at.getTime(),
              product: product.trackingProduct,
              fields: entitlementFields(
                hookId,
                entryId,
                billing.available && billing.plan ? { userPlan: billing.plan } : undefined,
                attribution?.campaignId,
                attribution?.placement,
              ),
              scope: checkoutScope(account.account),
            });
          },
        };
      },
    };
  }

  function launch(
    request: CheckoutRequest,
    product: Product,
    entryId: string,
    fromUpgrade = false,
    active = () => true,
    modalSource?: URL,
    openLink?: (href: string, remember: () => void) => void,
  ) {
    const { origin } = location;
    const pricing = billingUrl(links.pricing, origin);
    const consoleUrl = billingUrl(links.billingConsole, origin);
    const requestedUrl =
      typeof request.url === "string" ? billingUrl(request.url, origin) : undefined;
    if (
      request.url !== undefined &&
      (!requestedUrl || ![pricing?.origin, consoleUrl?.origin].includes(requestedUrl.origin))
    ) {
      return hostErr(
        "POLICY_DENIED",
        "The checkout URL does not belong to a configured billing origin",
      );
    }
    if (
      options.studio &&
      request.url !== undefined &&
      request.url !== links.pricing &&
      request.url !== links.billingConsole &&
      request.url !== gameSubscription
    )
      return hostErr("POLICY_DENIED", "Expected a registered Studio billing destination");
    if (game && !options.studio) {
      if (options.pairedGame === false) return hostOk({ opened: false });
      if (
        links.pricing !== gameSubscription ||
        (request.url !== undefined && request.url !== gameSubscription)
      )
        return hostErr("POLICY_DENIED", "Expected the registered Game subscription page");
    }
    if (!options.studio && !game && options.exitToBilling) {
      options.exitToBilling();
      return hostOk({ opened: true });
    }
    if (!pricing && !consoleUrl) return hostOk({ opened: false });
    const at = new Date();
    const path = location.pathname;
    const mode = pricingMode(Boolean(desktop));
    const campaignSelection = selection(request, product);

    const snapshot = session.snapshot();
    const { account, appUserId, billing } = snapshot;
    const { state } = account;
    const accountId = account.user?.id;
    const workspaceId = account.workspace?.id;
    const scope = checkoutScope(account);
    const attribution = {
      ...request.attribution,
      ...(billing.available && billing.plan && { userPlan: billing.plan }),
    };
    const native = desktop?.hasMethod("window", "openExternal") ? desktop : undefined;
    const detached =
      !native &&
      !openLink &&
      (detachedPricing(product, mode) || campaignSelection.placement === "shell.accountOffer");
    const popup = detached ? reservePricingWindow() : undefined;
    game?.setPopupBlocked(false);
    if (detached && !popup && !game) return hostOk({ opened: false });

    const pairedHeader =
      !options.studio &&
      game &&
      options.pairedGame &&
      request.hookId === "header_pricing" &&
      detached &&
      !fromUpgrade;
    const guest = pairedHeader && game.guestPricing();
    const gameHeader = Boolean(pairedHeader && (popup || guest));

    function navigate(bound?: string) {
      const campaign = campaigns.resolve(at, product.name, campaignSelection, {
        path,
        mode,
        state,
      });
      const useConsole = campaign?.destination === "console";
      const hostedModal = useConsole && campaign.placement === "motion:launchModal";
      const target =
        game || options.studio
          ? pricing
          : (requestedUrl ?? (useConsole ? consoleUrl : (pricing ?? consoleUrl)));
      if (!target) {
        popup?.close();
        return hostOk({ opened: false });
      }
      const handoffOrigin = isConsoleHandoffPath(target.pathname)
        ? consoleUrl?.origin
        : pricing?.origin;
      const customProductPricing =
        campaign?.placement?.startsWith(`${product.name}:`) && !isDefaultPricingUrl(target);
      const handoff =
        !options.studio && !openLink && !hostedModal && target.origin === handoffOrigin
          ? session.billingHandoff(gameHeader)
          : undefined;
      const link =
        bound ??
        pricingHref(gameHeader ? new URL("/pricing", origin) : target, snapshot, handoff, {
          source: pricingSource(request.hookId),
          trackingProduct: product.trackingProduct,
          entryId,
          at,
          attribution: gameHeader ? { ...campaign, entrySource: "header_pricing" } : campaign,
          explicit:
            !options.studio &&
            !gameHeader &&
            (Boolean(game) ||
              Boolean(requestedUrl) ||
              useConsole ||
              !pricing ||
              Boolean(customProductPricing)),
          modalSource: modalSource ?? (hostedModal ? new URL(location.href) : undefined),
        });
      const href = gameHeader ? bindGamePricing(link, handoff, snapshot, session.snapshot()) : link;
      if (!href || popup?.closed()) {
        if (href && popup) game?.setPopupBlocked(true);
        popup?.close();
        return hostOk({ opened: false });
      }
      const nativeExternal =
        native && !(openLink && target.origin === origin && !isPublicPricingPath(target.pathname));
      const fields = entitlementFields(
        request.hookId,
        entryId,
        attribution,
        campaign?.campaignId,
        campaign?.placement,
      );
      const remember = () =>
        rememberCheckout({ at: at.getTime(), product: product.trackingProduct, fields, scope });
      const launched = () => {
        options.track(
          product.trackingProduct,
          fromUpgrade
            ? upgradeEvent("ui_click", "view_plans", fields)
            : billingEvent(
                "ui_click",
                { page_name: "studio", area: "header", element: "open_pricing" },
                fields,
              ),
        );
        if (nativeExternal || !openLink) remember();
        return hostOk({ opened: true });
      };
      if (game && detached && !popup && !guest) {
        game.setPopupBlocked(true);
        if (options.studio) return hostOk({ opened: false });
        if (!options.exitToBilling) return hostOk({ opened: false });
        options.exitToBilling(launched);
        return hostOk({ opened: true });
      }
      if (nativeExternal)
        return openDesktopPricing(native, href).then((opened) =>
          opened ? launched() : hostOk({ opened: false }),
        );
      try {
        if (openLink) openLink(href, remember);
        else if (popup) popup.open(href);
        else location.assign(href);
      } catch {
        if (popup) game?.setPopupBlocked(true);
        popup?.close();
        return hostOk({ opened: false });
      }
      return launched();
    }

    if (options.studio) {
      if (
        state === "signed-out" ||
        (!fromUpgrade &&
          request.hookId === "header_pricing" &&
          (!request.url || request.url === links.pricing))
      )
        return navigate();
      const owner = billingOwner(snapshot);
      const page = location.href;
      const current = () =>
        !!owner && page === location.href && active() && owner === billingOwner(session.snapshot());
      const cancelled = () => {
        popup?.close();
        return hostOk({ opened: false });
      };
      if (!current()) return cancelled();
      const studio = options.studio;
      return studioCheckout(studio, snapshot).then(async (href) => {
        if (!href || !current()) return cancelled();
        const aborted = session.abortedReads();
        const verified = await session
          .getAccount(true)
          .catch(() => ({ state: "unavailable" as const }));
        if (
          verified?.state !== "signed-in" ||
          session.abortedReads() !== aborted ||
          verified.user?.id !== accountId ||
          verified.workspace?.id !== workspaceId ||
          !current()
        )
          return cancelled();
        return navigate(href);
      });
    }
    if (game && guest) {
      const aborted = session.abortedReads();
      return session.getAccount(true).then((verifiedGuest) => {
        if (
          active() &&
          session.abortedReads() === aborted &&
          verifiedGuest.state === "signed-out" &&
          game.guestPricing()
        )
          return navigate();
        popup?.close();
        return hostOk({ opened: false });
      });
    }
    if (game)
      return summary(true).then((verified) => {
        const current = session.snapshot().account;
        const latest = game.snapshot();
        if (
          !verified.available ||
          verified !== latest.billing ||
          !latest.upgradeHandoffEnabled ||
          !active() ||
          current.user?.id !== accountId ||
          current.workspace?.id !== workspaceId
        ) {
          popup?.close();
          return hostOk({ opened: false });
        }
        return navigate();
      });
    const pending = campaigns.refresh();
    const defaultHeader =
      !fromUpgrade &&
      !requestedUrl &&
      (request.hookId === undefined || request.hookId === "header_pricing");
    if (
      openLink ||
      !pending ||
      !(defaultHeader || campaignSelection.campaignId || campaignSelection.placement)
    )
      return navigate();
    return pending.then(() => {
      const current = session.snapshot();
      if (
        !active() ||
        current.account.state !== state ||
        current.account.user?.id !== accountId ||
        current.appUserId !== appUserId ||
        current.account.workspace?.id !== workspaceId
      ) {
        popup?.close();
        return hostOk({ opened: false });
      }
      return navigate();
    });
  }

  function openCheckout(
    request: CheckoutRequest,
    product = options.homeProduct(),
    active = () => true,
    modalSource?: URL,
    openLink?: (href: string, remember: () => void) => void,
  ) {
    if (!validRequest(request)) return hostErr("INVALID_PARAMS", "Invalid checkout attribution");
    const entryId = entryIdFor(request.entryId);
    return launch(request, product, entryId, false, active, modalSource, openLink);
  }

  function rememberCampaignCheckout(params: Record<string, unknown>, product: Product) {
    const { hookId, entryId, campaignId, placement } = params;
    if (
      typeof hookId !== "string" ||
      typeof entryId !== "string" ||
      !uuid.test(entryId) ||
      typeof campaignId !== "string" ||
      typeof placement !== "string" ||
      !placement.startsWith(`${product.name}:`)
    )
      return hostErr("INVALID_PARAMS", "Expected a product campaign placement and entry ID");
    const { account, billing } = session.snapshot();
    const at = new Date();
    const campaign = campaigns.resolve(
      at,
      product.name,
      { campaignId, placement },
      {
        path: location.pathname,
        mode: pricingMode(Boolean(desktop)),
        state: account.state,
      },
    );
    if (campaign) {
      rememberCheckout({
        at: at.getTime(),
        product: product.trackingProduct,
        fields: entitlementFields(
          hookId,
          entryId,
          billing.available && billing.plan ? { userPlan: billing.plan } : undefined,
          campaign.campaignId,
          campaign.placement,
        ),
        scope: checkoutScope(account),
      });
    }
    return hostOk(null);
  }

  function setUpgrade(next: Upgrade | null) {
    upgrade = next;
    for (const listener of listeners) listener();
  }

  function trackUpgrade(event: "ui_click" | "surface_view", element: string, current: Upgrade) {
    const { request, product, entryId } = current;
    const campaign = campaigns.resolve(new Date(), product.name, selection(request, product), {
      path: location.pathname,
      mode: pricingMode(Boolean(desktop)),
      state: session.snapshot().account.state,
    });
    options.track(
      product.trackingProduct,
      upgradeEvent(
        event,
        element,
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
      request.mode === "guest"
        ? session.canSignIn
        : options.studio
          ? Boolean(billingOwner(session.snapshot()))
          : game
            ? game.snapshot().upgradeHandoffEnabled && links.pricing === gameSubscription
            : Boolean(links.pricing || links.billingConsole);
    if (!canOpen) return hostOk({ opened: false });
    void campaigns.refresh();
    const current = {
      request,
      product,
      owner: billingOwner(session.snapshot()),
      entryId: entryIdFor(request.entryId),
    };
    setUpgrade(current);
    trackUpgrade("surface_view", "modal", current);
    return hostOk({ opened: true });
  }

  function focus() {
    const now = performance.now();
    if (now - lastFocus < 250) return;
    lastFocus = now;
    void checkout.refresh().then((refreshed) => {
      if (!refreshed) session.revalidate();
    });
  }

  return {
    game,
    start() {
      checkout.start(!desktop && !game);
      game?.start();
    },
    focus,
    getSummary: summary,
    headerPricingLink,
    rememberCampaignCheckout,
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
        if (
          !options.studio ||
          (upgrade.owner && upgrade.owner === billingOwner(session.snapshot()))
        )
          void launch(request, product, entryId, true);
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
            active() ? openCheckout(request, product, active) : hostOk({ opened: false }),
        },
        billingStatus(session.configured),
      );
    },
  };
}
