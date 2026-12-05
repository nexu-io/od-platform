/** Assembles the shell from the registry: products, capability providers, routing. */
import {
  hostOk,
  productBinding,
  type HostCapabilityProvider,
  type HostOffer,
  type TrackEvent,
} from "@opendesignai/contracts";
import { chromeProvider, type ChromeHost } from "./bridge/chrome.ts";
import { createEvents } from "./bridge/events.ts";
import { placeholderProviders } from "./bridge/placeholders.ts";
import { createProjects, projectsProvider } from "./bridge/projects.ts";
import { storageProvider } from "./bridge/storage.ts";
import { offerOf } from "./bridge/product-bridge.ts";
import { createI18n, type I18nOptions } from "./i18n/i18n.ts";
import { buildCatalog, isLoadable, type ShellProduct } from "./products/catalog.ts";
import { createSessions, type Sessions } from "./products/sessions.ts";
import type { ProductLoader } from "./products/sources.ts";
import type { HistoryCoordinator } from "./routing/history.ts";
import { createLeaveGuards, type LeaveGuards } from "./routing/leave.ts";
import type { ShellNavigation } from "./routing/navigation.ts";
import { compileRedirects, matchRedirect, type RedirectTable } from "./routing/redirects.ts";
import { createPersistence, type PersistenceOptions } from "./storage/persistence.ts";
import type { ShellRegistry } from "./registry.ts";
import { sessionProvider } from "./session/provider.ts";
import { createSession } from "./session/session.ts";
import { createTracking, trackingProvider } from "./tracking/tracking.ts";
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
  trackShell(
    event: TrackEvent,
    href?: string,
    signal?: AbortSignal,
  ): ReturnType<ReturnType<typeof createTracking>["track"]>;
  /** Set by `connectNavigation` once the router exists. */
  navigation: ShellNavigation;
  /** The new URL for an old one, while the product that owns it is enabled. */
  redirect(location: { pathname: string; search: string; hash: string }): string | null;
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
  const rules = compileRedirects(redirectTable as RedirectTable);
  const storageSettings = new Map(
    products.flatMap(({ name, manifest }) =>
      manifest?.od.storage ? [[name, manifest.od.storage]] : [],
    ),
  );
  const persistence = createPersistence({
    ...options.storage,
    legacyKeys: new Map(
      [...storageSettings].map(([name, storage]) => [name, storage.legacyKeys ?? []]),
    ),
  });
  const tracking = createTracking(registry.services?.product, persistence.shell);
  const home = resolveHome(registry.home, products);
  const productsByName = new Map(products.map((product) => [product.name, product]));
  const trackingProduct = (product: string) => {
    const manifest = productsByName.get(product)?.manifest;
    return manifest ? productBinding(manifest).trackingProduct : product;
  };
  const routeProduct = (href: string | null) => productsByName.get(href?.split(/[/?#]/)[1] ?? "");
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
  const session = createSession({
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
      const product = routeProduct(options.history.href()) ?? routeProduct(home);
      return product ? trackingProduct(product.name) : "shell";
    },
    track: (event, signal) => shell.trackShell(event, undefined, signal),
    accountChanged: (account) => sessions.broadcast("session@1", "accountChanged", account),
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
    trackShell(event, href = options.history.href(), signal) {
      const product = routeProduct(href) ?? routeProduct(home);
      return product
        ? tracking.track(trackingProduct(product.name), event, signal)
        : Promise.resolve(hostOk({ accepted: false }));
    },
    navigation: unconnected,
    redirect(location) {
      const found = matchRedirect(rules, location);
      return found && products.some((p) => p.name === found.product) ? found.to : null;
    },
    providersFor(product, guardActive = () => true) {
      const host: ChromeHost = {
        navigate: (to, { replace }) => shell.navigation.navigate(to, { replace }),
        back: (fallback) => shell.navigation.back(fallback),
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
        ...placeholderProviders(),
        sessionProvider(session),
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

/**
 * What the shell offers in negotiation; the same for every product.
 *
 * @internal Exported for its tests; knip --production ignores it.
 */
export function shellOffer(productService?: string): HostOffer {
  const inert: ChromeHost = { navigate() {}, back() {}, setTitle() {}, setLeaveGuard() {} };
  return offerOf([
    ...placeholderProviders(),
    sessionProvider(undefined, productService),
    trackingProvider(
      { track: async () => hostOk({ accepted: false }), flush: async () => {} },
      "shell",
    ),
    createI18n().provider,
    createEvents(createSessions()).provider,
    storageProvider(createPersistence().shell),
    chromeProvider(inert),
    projectsProvider(createProjects(), () => false),
  ]);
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
