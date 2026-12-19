/** Assembles the shell from the registry: products, capability providers, routing. */
import { shellApi } from "../../../registry/shell-mount.ts";
import { studioSettings, within } from "../../../registry/studio.ts";
import { gameSubscription } from "../../../registry/ogsd-game.ts";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import {
  isProductRoute,
  hostOk,
  isInAppPath,
  productApiPrefix,
  productBinding,
  productBasePath,
  type BillingSummary,
  type CheckoutRequest,
  type HostCapabilityProvider,
  type TrackEvent,
} from "@opendesignai/contracts";
import {
  compileRedirects,
  matchShellRedirect,
  type RedirectTable,
} from "../../../registry/shell-routes.ts";
import { createBilling } from "./billing/billing.ts";
import { createCampaignAttribution } from "./billing/campaigns.ts";
import { createCampaignRuntime, type CampaignView } from "./campaigns/runtime.ts";
import { CAMPAIGNS_ID, createCampaignSource, type InlineCampaigns } from "./campaigns/source.ts";
import { chromeProvider, type ChromeHost } from "./bridge/chrome.ts";
import { createEvents } from "./bridge/events.ts";
import { createProjects, projectsProvider } from "./bridge/projects.ts";
import { storageProvider } from "./bridge/storage.ts";
import { openDesktopPricing, type DesktopHost } from "./desktop/host.ts";
import { record } from "./diagnostics.ts";
import { createI18n, type I18nOptions } from "./i18n/i18n.ts";
import { createModels } from "./models/models.ts";
import { buildCatalog, isLoadable, type ShellProduct } from "./products/catalog.ts";
import { createSessions, type Sessions } from "./products/sessions.ts";
import type { ProductLoader } from "./products/sources.ts";
import type { HistoryCoordinator } from "./routing/history.ts";
import { createLeaveGuards, type LeaveGuards } from "./routing/leave.ts";
import type { ShellNavigation } from "./routing/navigation.ts";
import { createPersistence, type PersistenceOptions } from "./storage/persistence.ts";
import type { ShellRegistry } from "./registry.ts";
import { sessionProvider } from "./session/provider.ts";
import { createGameSession } from "./session/game-oidc.ts";
import { createSession } from "./session/session.ts";
import { campaignPricingHref, pricingMode } from "./session/pricing.ts";
import { shellOffer } from "./shell-offer.ts";
import { createTracking, trackingProvider } from "./tracking/tracking.ts";
import { createViewProbe } from "./view-probe.ts";
import { resolveSettingsSection } from "../../../registry/sections.ts";
import redirectTable from "../../../registry/redirects.json" with { type: "json" };
import migration from "../../../registry/migration.json" with { type: "json" };

export interface Shell {
  readonly studio?: ShellRegistry["studio"];
  readonly mount?: ShellRegistry["mount"];
  readonly desktop?: DesktopHost | undefined;
  readonly locale: string;
  i18n: ReturnType<typeof createI18n>;
  products: ShellProduct[];
  sidebar?: ShellRegistry["sidebar"];
  /** Where `/` leads, or null when no product is enabled. */
  home: string | null;
  /** Named destinations from the registry (`mcpSetup`, …), for B2c's pages. */
  links: Readonly<Record<string, string>>;
  services: Readonly<NonNullable<ShellRegistry["services"]>>;
  telemetry: Readonly<NonNullable<ShellRegistry["telemetry"]>>;
  history: HistoryCoordinator;
  viewProbe?: ReturnType<typeof createViewProbe>;
  sessions: Sessions;
  guards: LeaveGuards;
  projects: ReturnType<typeof createProjects>;
  events: ReturnType<typeof createEvents>;
  storage: ReturnType<typeof createPersistence>["shell"];
  tracking: ReturnType<typeof createTracking>;
  gameSession?: ReturnType<typeof createGameSession>;
  session: ReturnType<typeof createSession>;
  billing: ReturnType<typeof createBilling>;
  models: ReturnType<typeof createModels>;
  campaigns: ReturnType<typeof createCampaignRuntime>;
  startBilling(): void;
  headerPricingLink(
    entryId: string,
    badge?: CampaignView,
  ):
    | {
        href: string;
        detached: boolean;
        open(method: "keyboard" | "pointer", sameTab: boolean): Promise<void>;
      }
    | undefined;
  campaignPricingLink(pricing: string, badge: CampaignView): string;
  openCampaignCheckout(
    request: CheckoutRequest,
    modalSource?: URL,
    openLink?: (href: string, remember: () => void) => void,
  ): ReturnType<Shell["billing"]["openCheckout"]>;
  trackShell(
    event: TrackEvent,
    href?: string,
    signal?: AbortSignal,
  ): ReturnType<ReturnType<typeof createTracking>["track"]>;
  /** Set by `connectNavigation` once the router exists. */
  navigation: ShellNavigation;
  productLoadFailed?(): void;
  retryProductLoad?(): void;
  /** The new URL for an old one, while the product that owns it is enabled. */
  redirect(
    location: { pathname: string; search: string; hash: string },
    options?: { productRoute: boolean },
  ): string | null;
  /** Capability providers bound to one product; a new set for each mount. */
  providersFor(
    product: string,
    guardActive?: () => boolean,
    lifetime?: AbortSignal,
  ): HostCapabilityProvider[];
  /** Restores the default title if `product` set the current one. */
  resetTitle(product: string): void;
}

export interface ShellOptions {
  desktop?: DesktopHost | undefined;
  registry: ShellRegistry;
  initialCampaigns?: InlineCampaigns;
  loaders: readonly ProductLoader[];
  history: HistoryCoordinator;
  viewDataset?: DOMStringMap;
  productLoadFailed?(): void;
  retryProductLoad?(): void;
  languages?: I18nOptions["languages"];
  setDocumentLocale?(locale: string): void;
  ask(message: string): boolean | Promise<boolean>;
  setDocumentTitle(title: string): void;
  defaultTitle: string;
  storage?: Omit<PersistenceOptions, "legacyKeys" | "sharedLocale">;
}

export function createShell(options: ShellOptions): Shell {
  const { registry, desktop } = options;
  const products = buildCatalog(
    registry.products,
    options.loaders,
    shellOffer(registry.services?.product),
  );
  if (registry.studio)
    for (const product of products) product.basePath = studioSettings(registry.studio).mountBase;
  const sessions = createSessions();
  const viewProbe = options.viewDataset && createViewProbe(options.history, options.viewDataset);
  const guards = createLeaveGuards(options.ask);
  const productsByName = new Map(products.map((product) => [product.name, product]));
  const redirects = compileRedirects(
    redirectTable as RedirectTable,
    (product) => productsByName.has(product),
    productBasePath,
  );
  const storageSettings = new Map(
    products.flatMap(({ name, manifest }) =>
      manifest?.od.storage ? [[name, manifest.od.storage]] : [],
    ),
  );
  const persistence = createPersistence({
    ...options.storage,
    sharedLocale: Boolean(registry.mount || registry.ogsdGame),
    legacyKeys: new Map(
      [...storageSettings].map(([name, storage]) => [name, storage.legacyKeys ?? []]),
    ),
  });
  const home = resolveHome(registry.home, products);
  const trackingProduct = (product: string) => {
    const manifest = productsByName.get(product)?.manifest;
    return manifest ? productBinding(manifest).trackingProduct : product;
  };
  const trackingService = registry.ogsdGame ? undefined : registry.services?.product;
  const trackingPrefix = trackingService?.replace(/\/$/u, "");
  const legacyTrackingOwner =
    trackingPrefix &&
    (migration.prefixes.includes(trackingPrefix) ||
      trackingPrefix === productApiPrefix(migration.product))
      ? trackingProduct(migration.product)
      : undefined;
  const diagnosticsAllowed = (): boolean =>
    !registry.mount || session.snapshot().pair === "matched";
  const tracking = createTracking(
    trackingService,
    persistence.shell,
    legacyTrackingOwner,
    diagnosticsAllowed,
  );
  const routeProduct = (href: string | null) => {
    const pathname = href?.split(/[?#]/, 1)[0] ?? "";
    const direct = products.find(({ basePath }) => within(pathname, basePath));
    if (registry.studio) return direct;
    if (!href || !redirects.gameEnabled || !isInAppPath(pathname)) return direct;
    const target = matchShellRedirect(
      redirects,
      new URL(href, "https://shell.invalid"),
      isInAppPath,
      Boolean(direct),
    );
    return target ? productsByName.get(target.product) : direct;
  };
  const i18n = createI18n({
    storage: persistence.shell,
    languages: options.languages,
    defaultLocale: registry.defaultLocale,
    onChange(locale) {
      options.setDocumentLocale?.(locale);
      sessions.broadcast("i18n@1", "localeChanged", { locale });
    },
  });
  options.setDocumentLocale?.(i18n.getSnapshot().locale);
  const campaignSource = createCampaignSource(
    options.initialCampaigns,
    registry.studio ? studioSettings(registry.studio).serviceBase : shellApi(registry.mount),
  );
  const campaigns = createCampaignAttribution(campaignSource);
  const models = createModels(registry.services?.product, () =>
    sessions.broadcast("models@1", "catalogChanged", null),
  );
  let catalogScope: string | undefined;
  const currentProduct = () => routeProduct(options.history.href()) ?? routeProduct(home);
  const summaryChanged = (summary: BillingSummary) =>
    sessions.broadcast("billing@1", "summaryChanged", summary);
  const session: ReturnType<typeof createSession> = createSession({
    desktop,
    ...((desktop || registry.ogsdGame) && { onVisible: () => billing.focus() }),
    ...(registry.ogsdGame && { onRevalidated: () => billing.game?.revalidate() }),
    mount: registry.mount,
    studio: registry.studio,
    studioLegacyTest: registry.studioLegacyTest,
    ogsdGame: registry.ogsdGame,
    product: registry.services?.product,
    auth: registry.services?.auth,
    pricing: registry.links?.pricing,
    get locale() {
      return i18n.getSnapshot().locale;
    },
    storage: persistence.shell,
    tracking,
    history: options.history,
    href: () => options.history.href(),
    trackingProduct: () => {
      const product = currentProduct();
      return product ? trackingProduct(product.name) : "shell";
    },
    pricingAttribution: (at) =>
      campaigns.resolve(at, currentProduct()?.name, undefined, {
        path: location.pathname,
        mode: pricingMode(Boolean(desktop)),
        state: session.snapshot().account.state,
      }),
    track: (event, signal) => shell.trackShell(event, undefined, signal),
    accountChanged(account) {
      const scope = JSON.stringify([account.state, account.user?.id, account.workspace?.id]);
      if (scope !== catalogScope) {
        if (registry.mount && catalogScope) projects.clear(migration.product);
        if (registry.ogsdGame && catalogScope) projects.clear(GAME_PRODUCT);
        catalogScope = scope;
        if (models.configured) models.invalidate();
      }
      sessions.broadcast("session@1", "accountChanged", account);
    },
    billingChanged: summaryChanged,
  });
  if (registry.mount)
    session.subscribe(() => {
      if (!diagnosticsAllowed()) tracking.diagnostics.discard();
    });
  const projects = createProjects();
  const gameSession =
    registry.gameTestOidc && location.origin === "https://apps-test.powerformer.net"
      ? createGameSession(session, () => projects.clear(GAME_PRODUCT))
      : undefined;
  const billingProduct = (product: ShellProduct | undefined) =>
    product
      ? { name: product.name, trackingProduct: trackingProduct(product.name) }
      : { trackingProduct: "shell" };
  const billing = createBilling({
    studio: registry.studio,
    desktop,
    service: registry.services?.product,
    ogsdGame: registry.ogsdGame,
    pairedGame: registry.pairedGame,
    links: { ...registry.links },
    ...((registry.mount || registry.ogsdGame) && {
      exitToBilling: (onNavigated) =>
        shell.navigation.navigate(gameSubscription, onNavigated && { onNavigated }),
    }),
    get locale() {
      return i18n.getSnapshot().locale;
    },
    session,
    storage: persistence.shell,
    campaigns,
    homeProduct: () => billingProduct(routeProduct(home)),
    track: (product, event) => {
      void tracking.track(product, event);
    },
    catalogChanged: () => {
      if (models.configured) models.invalidate();
    },
    summaryChanged,
  });
  let titleOwner: string | null = null;
  const shell: Shell = {
    studio: registry.studio,
    mount: registry.mount,
    desktop,
    get locale() {
      return i18n.getSnapshot().locale;
    },
    i18n,
    products,
    sidebar: registry.ogsdGame ? undefined : registry.sidebar,
    home,
    ...(options.productLoadFailed && { productLoadFailed: options.productLoadFailed }),
    ...(options.retryProductLoad && { retryProductLoad: options.retryProductLoad }),
    links: { ...registry.links },
    services: { ...registry.services },
    telemetry: { ...registry.telemetry },
    history: options.history,
    ...(viewProbe && { viewProbe }),
    sessions,
    guards,
    projects,
    ...(gameSession && { gameSession }),
    events: createEvents(sessions),
    storage: persistence.shell,
    tracking,
    session,
    billing,
    models,
    campaigns: createCampaignRuntime({
      mountBase: registry.mount?.mountBase,
      source: campaignSource,
      storage: persistence.shell,
      previewEnabled: import.meta.env.DEV,
      context() {
        const href = options.history.href();
        const path = new URL(href, "https://shell.invalid").pathname;
        return {
          href,
          product: (path === "/settings" || path.startsWith("/settings/")
            ? currentProduct()
            : routeProduct(href)
          )?.name,
          path,
          mode: pricingMode(Boolean(desktop)),
          state: session.snapshot().account.state,
          locale: i18n.getSnapshot().locale,
        };
      },
      subscribeContext: (listener) => [
        options.history.subscribe(listener),
        i18n.subscribe(listener),
        session.subscribe(listener),
      ],
      changed: () => {
        sessions.broadcast(CAMPAIGNS_ID, "changed", null);
      },
      track: (event) => {
        void shell.trackShell(event);
      },
    }),
    startBilling() {
      if (session.configured || registry.links?.pricing || registry.links?.billingConsole) {
        if (!registry.ogsdGame) void campaigns.refresh();
        billing.start();
      }
    },
    headerPricingLink(entryId, badge) {
      const product = currentProduct();
      const billingContext = billingProduct(product);
      const link = billing.headerPricingLink(billingContext, entryId, badge);
      if (!link) return;
      return {
        href: link.href,
        detached: link.detached,
        async open(method, sameTab) {
          const explore = product && `${product.basePath}/explore`;
          const { href, pathname } = location;
          const page =
            explore && (pathname === explore || pathname.startsWith(`${explore}/`))
              ? "explore"
              : "studio";
          const { event, remember } = link.click(page, method);
          const native = desktop?.hasMethod("window", "openExternal") ? desktop : undefined;
          if (!sameTab && !native) remember();
          await tracking.flushBeforeLeaving((signal) =>
            tracking.track(billingContext.trackingProduct, event, signal),
          );
          if (native) {
            if (await openDesktopPricing(native, link.href)) remember();
          } else if (sameTab && location.href === href) {
            location.assign(link.href);
            remember();
          }
        },
      };
    },
    campaignPricingLink(pricing, badge) {
      const at = new Date();
      const product = billingProduct(currentProduct());
      const attribution = campaigns.resolve(at, product.name, badge, {
        path: location.pathname,
        mode: pricingMode(Boolean(desktop)),
        state: session.snapshot().account.state,
      });
      const href = campaignPricingHref({
        desktop: Boolean(desktop),
        pricing,
        authHandoff: undefined,
        locale: i18n.getSnapshot().locale,
        trackingProduct: product.trackingProduct,
        source: "header_pricing",
        explicit: true,
        at,
        attribution,
      });
      return href ?? pricing;
    },
    openCampaignCheckout(request, modalSource, openLink) {
      const product = currentProduct();
      return billing.openCheckout(
        request,
        billingProduct(product),
        () => currentProduct() === product,
        modalSource,
        openLink,
      );
    },
    trackShell(event, href = options.history.href(), signal) {
      if (registry.mount && session.snapshot().pair !== "matched")
        return Promise.resolve(hostOk({ accepted: false }));
      const product = routeProduct(href) ?? routeProduct(home);
      return product
        ? tracking.track(trackingProduct(product.name), event, signal)
        : Promise.resolve(hostOk({ accepted: false }));
    },
    navigation: unconnected,
    redirect(location, { productRoute } = { productRoute: false }) {
      if (registry.mount || registry.studio) return null;
      const target = matchShellRedirect(
        redirects,
        location,
        isInAppPath,
        productRoute || products.some(({ name }) => isProductRoute(name, location.pathname)),
      )?.to;
      if (target) return target;
      if (
        redirects.gameEnabled &&
        home &&
        location.pathname === "/" &&
        (location.search.length > 1 || location.hash.length > 1)
      ) {
        const url = new URL(home, "https://shell.invalid");
        if (location.search.length > 1)
          url.search = location.search + (url.search ? `&${url.search.slice(1)}` : "");
        if (location.hash.length > 1) url.hash = location.hash;
        return url.pathname + url.search + url.hash;
      }
      return null;
    },
    providersFor(product, guardActive = () => true, lifetime) {
      const host: ChromeHost = {
        navigate: (to, { replace }) => shell.navigation.navigate(to, { replace }),
        back: (fallback) => shell.navigation.back(fallback),
        openSettings(section) {
          const target = resolveSettingsSection(section);
          if (section !== undefined && !target) {
            const type = "unknown-settings-section";
            record({ type, product });
            tracking.diagnostics.record(type, "A product requested an unknown settings section");
          }
          shell.navigation.navigate(target ? `/settings/${target}` : "/settings");
        },
        setTitle(title) {
          if (sessions.mounted() !== product) return;
          titleOwner = title === null ? null : product;
          options.setDocumentTitle(title ?? options.defaultTitle);
        },
        setLeaveGuard(guard, id) {
          if (guardActive()) guards.set(product, guard, id);
        },
        requestSignIn: session.requestSignIn,
        ...(product === GAME_PRODUCT &&
          session.popupSignIn && { popupSignIn: session.popupSignIn }),
        confirmLeave: (requestId) => guardActive() && guards.confirm(product, requestId),
      };
      return [
        sessionProvider(
          session,
          undefined,
          product === GAME_PRODUCT ? gameSession?.refresh : undefined,
        ),
        billing.provider({ name: product, trackingProduct: trackingProduct(product) }, guardActive),
        ...(models.configured ? [models.provider] : []),
        shell.campaigns.provider(product, shell.links, (params) =>
          guardActive()
            ? billing.rememberCampaignCheckout(params, {
                name: product,
                trackingProduct: trackingProduct(product),
              })
            : hostOk(null),
        ),
        trackingProvider(tracking, trackingProduct(product)),
        i18n.provider,
        shell.events.provider,
        storageProvider(
          persistence.forProduct(product, storageSettings.get(product)?.schemaVersion),
        ),
        chromeProvider(host, lifetime),
        projectsProvider(shell.projects, guardActive),
      ];
    },
    resetTitle(product) {
      if (titleOwner !== product) return;
      titleOwner = null;
      options.setDocumentTitle(options.defaultTitle);
    },
  };
  return shell;
}

/** @internal Re-exported for existing shell callers. */
export { shellOffer };

/**
 * `home` from the registry when it leads into an enabled product (B2 decision 4); otherwise
 * the first enabled product that can load, else the first enabled product.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export function resolveHome(
  home: string | undefined,
  products: readonly ShellProduct[],
): string | null {
  const pathname = home?.split(/[?#]/, 1)[0] ?? "";
  if (home && products.some(({ basePath }) => within(pathname, basePath))) return home;
  return (products.find(isLoadable) ?? products[0])?.basePath ?? null;
}

const unconnected: ShellNavigation = {
  navigate() {
    throw new Error("the shell's navigation is not connected yet");
  },
  back() {
    throw new Error("the shell's navigation is not connected yet");
  },
  leaving: () => null,
  left() {},
  subscribe: () => () => {},
};
