/** Assembles the shell from the registry: products, capability providers, routing. */
import {
  hostOk,
  isInAppPath,
  productBinding,
  type BillingSummary,
  type CheckoutRequest,
  type HostCapabilityProvider,
  type TrackEvent,
} from "@opendesignai/contracts";
import {
  compileRedirects,
  matchRedirect,
  type RedirectTable,
} from "../../../registry/shell-routes.ts";
import { createBilling } from "./billing/billing.ts";
import { createCampaignAttribution } from "./billing/campaigns.ts";
import { createCampaignRuntime, type CampaignView } from "./campaigns/runtime.ts";
import { CAMPAIGNS_ID, createCampaignSource } from "./campaigns/source.ts";
import { chromeProvider, type ChromeHost } from "./bridge/chrome.ts";
import { createEvents } from "./bridge/events.ts";
import { createProjects, projectsProvider } from "./bridge/projects.ts";
import { storageProvider } from "./bridge/storage.ts";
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
import { createSession } from "./session/session.ts";
import { campaignPricingHref, pricingMode } from "./session/pricing.ts";
import { shellOffer } from "./shell-offer.ts";
import { createTracking, trackingProvider } from "./tracking/tracking.ts";
import { resolveSettingsSection } from "./ui/settings/sections.ts";
import redirectTable from "../../../registry/redirects.json" with { type: "json" };

export interface Shell {
  readonly locale: string;
  i18n: ReturnType<typeof createI18n>;
  products: ShellProduct[];
  /** Where `/` leads, or null when no product is enabled. */
  home: string | null;
  /** Named destinations from the registry (`mcpSetup`, …), for B2c's pages. */
  links: Readonly<Record<string, string>>;
  services: Readonly<NonNullable<ShellRegistry["services"]>>;
  telemetry: Readonly<NonNullable<ShellRegistry["telemetry"]>>;
  history: HistoryCoordinator;
  sessions: Sessions;
  guards: LeaveGuards;
  projects: ReturnType<typeof createProjects>;
  events: ReturnType<typeof createEvents>;
  storage: ReturnType<typeof createPersistence>["shell"];
  tracking: ReturnType<typeof createTracking>;
  session: ReturnType<typeof createSession>;
  billing: ReturnType<typeof createBilling>;
  models: ReturnType<typeof createModels>;
  campaigns: ReturnType<typeof createCampaignRuntime>;
  startBilling(): void;
  headerPricingLink(
    entryId: string,
  ):
    | { href: string; open(method: "keyboard" | "pointer", sameTab: boolean): Promise<void> }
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
  /** The new URL for an old one, while the product that owns it is enabled. */
  redirect(
    location: { pathname: string; search: string; hash: string },
    options?: { productRoute: boolean },
  ): string | null;
  /** Capability providers bound to one product; a new set for each mount. */
  providersFor(product: string, guardActive?: () => boolean): HostCapabilityProvider[];
  /** Restores the default title if `product` set the current one. */
  resetTitle(product: string): void;
}

export interface ShellOptions {
  registry: ShellRegistry;
  loaders: readonly ProductLoader[];
  history: HistoryCoordinator;
  languages?: I18nOptions["languages"];
  initialLocale?: I18nOptions["initialLocale"];
  serverRender?: boolean;
  setDocumentLocale?(locale: string): void;
  ask(message: string): boolean | Promise<boolean>;
  setDocumentTitle(title: string): void;
  defaultTitle: string;
  storage?: Omit<PersistenceOptions, "legacyKeys">;
}

export function createShell(options: ShellOptions): Shell {
  const { registry } = options;
  const products = buildCatalog(
    registry.products,
    options.loaders,
    shellOffer(registry.services?.product),
  );
  const sessions = createSessions();
  const guards = createLeaveGuards(options.ask);
  const productsByName = new Map(products.map((product) => [product.name, product]));
  const { rules, productBookmarks } = compileRedirects(redirectTable as RedirectTable, (product) =>
    productsByName.has(product),
  );
  const storageSettings = new Map(
    products.flatMap(({ name, manifest }) =>
      manifest?.od.storage ? [[name, manifest.od.storage]] : [],
    ),
  );
  const persistence = createPersistence({
    ...options.storage,
    ...(options.serverRender
      ? {}
      : {
          legacyKeys: new Map(
            [...storageSettings].map(([name, storage]) => [name, storage.legacyKeys ?? []]),
          ),
        }),
  });
  const tracking = createTracking(registry.services?.product, persistence.shell);
  const home = resolveHome(registry.home, products);
  const trackingProduct = (product: string) => {
    const manifest = productsByName.get(product)?.manifest;
    return manifest ? productBinding(manifest).trackingProduct : product;
  };
  const routeProduct = (href: string | null) => productsByName.get(href?.split(/[/?#]/)[1] ?? "");
  const i18n = createI18n({
    storage: persistence.shell,
    languages: options.languages,
    initialLocale: options.initialLocale,
    defaultLocale: registry.defaultLocale,
    onChange(locale) {
      options.setDocumentLocale?.(locale);
      sessions.broadcast("i18n@1", "localeChanged", { locale });
    },
  });
  options.setDocumentLocale?.(i18n.getSnapshot().locale);
  const campaignSource = createCampaignSource();
  const campaigns = createCampaignAttribution(campaignSource);
  const models = createModels(registry.services?.product, () =>
    sessions.broadcast("models@1", "catalogChanged", null),
  );
  let catalogScope: string | undefined;
  const currentProduct = () => routeProduct(options.history.href()) ?? routeProduct(home);
  const summaryChanged = (summary: BillingSummary) =>
    sessions.broadcast("billing@1", "summaryChanged", summary);
  const session: ReturnType<typeof createSession> = createSession({
    product: registry.services?.product,
    auth: registry.services?.auth,
    pricing: registry.links?.pricing,
    get locale() {
      return i18n.getSnapshot().locale;
    },
    storage: persistence.shell,
    tracking,
    href: () => options.history.href(),
    trackingProduct: () => {
      const product = currentProduct();
      return product ? trackingProduct(product.name) : "shell";
    },
    pricingAttribution: (at) =>
      campaigns.resolve(at, currentProduct()?.name, undefined, {
        path: location.pathname,
        mode: pricingMode(),
        state: session.snapshot().account.state,
      }),
    track: (event, signal) => shell.trackShell(event, undefined, signal),
    accountChanged(account) {
      const scope = JSON.stringify([account.state, account.user?.id, account.workspace?.id]);
      if (scope !== catalogScope) {
        catalogScope = scope;
        if (models.configured) models.invalidate();
      }
      sessions.broadcast("session@1", "accountChanged", account);
    },
    billingChanged: summaryChanged,
  });
  const billingProduct = (product: ShellProduct | undefined) =>
    product
      ? { name: product.name, trackingProduct: trackingProduct(product.name) }
      : { trackingProduct: "shell" };
  const billing = createBilling({
    service: registry.services?.product,
    links: { ...registry.links },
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
    get locale() {
      return i18n.getSnapshot().locale;
    },
    i18n,
    products,
    home,
    links: { ...registry.links },
    services: { ...registry.services },
    telemetry: { ...registry.telemetry },
    history: options.history,
    sessions,
    guards,
    projects: createProjects(),
    events: createEvents(sessions),
    storage: persistence.shell,
    tracking,
    session,
    billing,
    models,
    campaigns: createCampaignRuntime({
      source: campaignSource,
      storage: persistence.shell,
      previewEnabled: import.meta.env.DEV,
      context() {
        const href = options.history.href();
        return {
          href,
          product: routeProduct(href)?.name,
          path: new URL(href, "https://shell.invalid").pathname,
          mode: pricingMode(),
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
        void campaigns.refresh();
        billing.start();
      }
    },
    headerPricingLink(entryId) {
      const product = currentProduct();
      const billingContext = billingProduct(product);
      const link = billing.headerPricingLink(billingContext, entryId);
      if (!link) return;
      return {
        href: link.href,
        async open(method, sameTab) {
          const explore = product && `${product.basePath}/explore`;
          const { href, pathname } = location;
          const page =
            explore && (pathname === explore || pathname.startsWith(`${explore}/`))
              ? "explore"
              : "studio";
          const { event, remember } = link.click(page, method);
          if (!sameTab) remember();
          await tracking.flushBeforeLeaving((signal) =>
            tracking.track(billingContext.trackingProduct, event, signal),
          );
          if (sameTab && location.href === href) {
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
        mode: pricingMode(),
        state: session.snapshot().account.state,
      });
      const href = campaignPricingHref({
        pricing,
        authHandoff: undefined,
        locale: i18n.getSnapshot().locale,
        trackingProduct: product.trackingProduct,
        source: "openmotion_header_pricing",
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
      const product = routeProduct(href) ?? routeProduct(home);
      return product
        ? tracking.track(trackingProduct(product.name), event, signal)
        : Promise.resolve(hostOk({ accepted: false }));
    },
    navigation: unconnected,
    redirect(location, { productRoute } = { productRoute: false }) {
      const { pathname } = location;
      const bookmark = productBookmarks.find(
        ([from]) => pathname === from || pathname.startsWith(`${from}/`),
      );
      if (productRoute && !bookmark) return null;
      let targetPath = pathname;
      if (bookmark) targetPath = `${bookmark[1]}${pathname.slice(bookmark[0].length)}`;
      else if (pathname === "/" && isAttributedHome(location.search, location.hash))
        targetPath = "/explore";
      return matchRedirect(rules, { ...location, pathname: targetPath }, isInAppPath)?.to ?? null;
    },
    providersFor(product, guardActive = () => true) {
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
        confirmLeave: (requestId) => guardActive() && guards.confirm(product, requestId),
      };
      return [
        sessionProvider(session),
        billing.provider({ name: product, trackingProduct: trackingProduct(product) }, guardActive),
        ...(models.configured ? [models.provider] : []),
        shell.campaigns.provider(product),
        trackingProvider(tracking, trackingProduct(product)),
        i18n.provider,
        shell.events.provider,
        storageProvider(
          persistence.forProduct(product, storageSettings.get(product)?.schemaVersion),
        ),
        chromeProvider(host),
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

function isAttributedHome(search: string, hash: string): boolean {
  const query = new URLSearchParams(search);
  const checkout = query.get("checkout");
  return (
    (checkout === "success" ||
      checkout === "cancel" ||
      [...query.keys()].some((key) => key.startsWith("utm_") || key.startsWith("od_entry_"))) &&
    !["page", "project", "session"].some((key) => query.has(key)) &&
    query.get("templates") !== "1" &&
    query.get("hostChrome") !== "1" &&
    !hash.startsWith("#project/")
  );
}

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
  const first = home?.split(/[/?#]/)[1];
  if (home && products.some((product) => product.name === first)) return home;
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
