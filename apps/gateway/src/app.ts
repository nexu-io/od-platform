import { designCloud } from "./design-cloud.ts";
import { designShell } from "../../../registry/design-delivery.ts";
import { cookieName, filterCookies, scopeCookies, rewriteLocation } from "./proxy-response.ts";
import {
  mountLocation,
  mountedGateway,
  mountedService,
  mountRegistry,
  motionServicePath,
  type MotionMount,
} from "./motion-mount.ts";
import { ogsdApiHandler } from "./ogsd-api.ts";
import { activeOptions, checkLane, separateGame, productionGameRegistry } from "./ogsd.ts";
import { ogsdDual, ogsdApi, ogsdBase } from "../../../registry/ogsd-game.ts";
import type { accountRollout } from "./account-rollout.ts";
import { gameOidc, readFixedCatalogue } from "./game-oidc.ts";
import { gameCookiePrefix } from "./game-oidc-cookies.ts";
import { mountedGame, gamePath } from "./game-session.ts";
import type { readGameCloudflare, readGameSigning, readMotionEditorPreload } from "./env.ts";
import { serveGameRequest } from "./game-document.ts";
import { join } from "node:path";
import type { HttpBindings } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { proxy } from "hono/proxy";
import { CAMPAIGNS_PATH, CAMPAIGNS_TTL_MS } from "../../../registry/campaign-schema.ts";
import { isPrPreviewPath } from "../../../registry/pr-preview.ts";
import { RELEASE_HEADER } from "../../../registry/release.ts";
import { SOURCE_MAP_PATH } from "../../../registry/source-maps.ts";
import { designMachineRoute } from "../../../registry/design-test-machine.ts";
import type { DesignMachineVerifier, MachineDenyReason } from "./design-test-machine.ts";
import { appArtifactArchive, archiveProducts } from "./app-artifact-archive.ts";
import type { AssetArchive } from "./asset-archive.ts";
import { campaignSource } from "./campaigns.ts";
import { fetchWithHost, setForwardedHeaders } from "./fetch-with-host.ts";
import {
  DESIGN_PRODUCT,
  designTestHeaders,
  isDesignTestHost,
  isDesignTestPath,
  type DesignTestAccess,
} from "./design-test.ts";
import { GAME_PRODUCT, GAME_AUTH_PREFIX, isGameAuthPath } from "../../../registry/game-routing.ts";
import { GAME_CATALOGUE_ROUTE } from "./game-catalogue.ts";
import { GAME_FIXTURE_MODULE, GAME_FIXTURE_ORIGIN } from "../../../registry/game-fixture.ts";
import {
  gameFixtureEnabled,
  gameFixtureModule,
  gameFixtureRegistry,
  gameFixtureResponse,
} from "./game-fixture.ts";
import { FEATURE_PROBE_PATH, type FeatureProbeDecision } from "../../../registry/feature-probe.ts";
import type { createTestFeatureDecision } from "./feature-decision.ts";
import { registerFeatureOfrep } from "./feature-ofrep.ts";
import migration from "../../../registry/migration.json" with { type: "json" };
import {
  STAGING_APP_ARCHIVE_PREFIX,
  STAGING_ENV,
  stagingServicesAreIsolated,
} from "../../../registry/staging-release.ts";
import { production } from "../../../registry/production-release.ts";
import { productionDelivery } from "./production-release.ts";
import { appReleasePath, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { motionStartupReader } from "./motion-document.ts";
import type { CurrentPointerReader } from "./pointers/dynamo.ts";
import type { ReleaseAudience } from "./pointers/model.ts";
import { serveMotionFile } from "./motion-store.ts";
import {
  registerPreviewRoutes,
  stripPrPreviewRequest,
  stripPrPreviewResponse,
  type PreviewRoutes,
} from "./pr-preview.ts";
import { publishRegistry, type GatewayRegistry } from "./registry.ts";
import { proxyResource, responseHeaders } from "./response-headers.ts";
import { withReleaseMeta } from "./release.ts";
import {
  gatewayRequestId,
  noteGatewayDrillFault,
  noteGatewayIngress,
  noteGatewayRoute,
  noteProxyTarget,
  noteUpstreamResponse,
} from "./request-observation.ts";
import {
  STATISTICS_CONSENT_PATH,
  STATISTICS_CONSENT_COOKIE,
} from "../../../registry/statistics-consent.ts";
import type { createStatisticsConsent } from "./statistics-consent.ts";
import { VISITOR_CONSENT_PATH, type SyntheticGate } from "../../../registry/visitor-consent.ts";
import { gatewayRouteContract } from "./request-routes.ts";
import {
  createTestSessionObserver,
  stripSyntheticSession,
  SYNTHETIC_SESSION_CONTROL_PATH,
  type createSyntheticSessionController,
  type TestSessionObservation,
} from "./session-observation.ts";
import {
  registerVisitorConsent,
  reservedVisitorCookie,
  stripSyntheticConsentHeader,
  type VisitorConsentSettings,
} from "./visitor-consent.ts";
import {
  acceptsHtml,
  documentAudience,
  serveShell,
  unavailablePage,
  type ShellHeaders,
} from "./shell.ts";

export { localDesignIssuer } from "./design-assertion.ts";
export const motionApiPrefix = "/motion-api";

export interface GatewayOptions {
  registry: GatewayRegistry;
  mount?: MotionMount;
  ogsdTrusted?: NonNullable<ReturnType<typeof import("./env.ts").readGameFullSite>>["trusted"];
  motionEditorPreload?: ReturnType<typeof readMotionEditorPreload>;
  deployment?: string;
  gameCloudflare?: ReturnType<typeof readGameCloudflare>;
  gameSigning?: ReturnType<typeof readGameSigning>;
  sharedDesign?: boolean;
  designFrames?: ReadonlyMap<string, string> | undefined;
  designLocalFrames?: string | undefined;
  designIssuer?: ReturnType<typeof import("./env.ts").readDesignIssuer>;
  designTest?: DesignTestAccess;
  designMachine?: DesignMachineVerifier;
  prPreview?: PreviewRoutes<GatewayEnv>;
  prFrontendPreview?: (request: Request) => Promise<Response>;
  localRouting?: { product?: string; prefixes: readonly string[] };
  shellDir?: string;
  motionStore?: string;
  motionPointer?: CurrentPointerReader;
  accountRollout?: ReturnType<typeof accountRollout>;
  productionAudience?: (request: Request) => Promise<ReleaseAudience | undefined>;
  releaseAudience?: (request: Request) => Promise<ReleaseAudience | undefined>;
  statisticsConsent?: ReturnType<typeof createStatisticsConsent>;
  appStore?: string;
  productionGame?: "paired" | "standalone";
  productionKeys?: (app: string) => Promise<string>;
  appArchive?: AssetArchive;
  appPointers?: ReadonlyMap<string, CurrentPointerReader>;
  assetArchive?: AssetArchive;
  releaseId?: string;
  responseHeaderHosts?: ReadonlySet<string>;
  shellHeaders?: ShellHeaders;
  campaignsPath?: string | URL;
  campaignClock?: () => number;
  isShuttingDown?: () => boolean;
  isDraining?: () => boolean;
  fetch?: typeof fetchWithHost;
  upstreamTimeoutMs?: number;
  testFeature?: ((request: Request) => Promise<FeatureProbeDecision>) &
    Partial<Pick<ReturnType<typeof createTestFeatureDecision>, "evaluate" | "revision">>;
  featureTiming?: Parameters<typeof registerFeatureOfrep>[3];
  testSessionObservation?: TestSessionObservation;
  visitorConsent?: VisitorConsentSettings;
  trafficDrillController?: NonNullable<ReturnType<typeof createSyntheticSessionController>>;
}

const UPSTREAM_HEADER_TIMEOUT_MS = 30_000;
const NO_STORE = { "Cache-Control": "no-store" };
const HEALTH_PATH = "/healthz";
const READY_PATH = "/readyz";
const REGISTRY_PATH = "/__od/registry";
const API_PATH = "/api";
const INSTALL_PATH = "/install.md";
const SERVICE_PREFIXES = ["/auth", "/mcp", "/oauth", "/connect", "/mcp-ui", "/.well-known"];
const LEGACY_API_SEGMENTS = new Set(migration.legacyApiSegments);
const GATEWAY_RESOURCES = new Set([
  HEALTH_PATH,
  READY_PATH,
  REGISTRY_PATH,
  CAMPAIGNS_PATH,
  VISITOR_CONSENT_PATH,
  STATISTICS_CONSENT_PATH,
  INSTALL_PATH,
]);

export function gatewayOwnsPath(path: string, prefixes: readonly string[]): boolean {
  return (
    GATEWAY_RESOURCES.has(path) ||
    isPrPreviewPath(path) ||
    [API_PATH, ...SERVICE_PREFIXES, ...prefixes].some(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    )
  );
}

type GatewayEnv = { Bindings: HttpBindings };

export function createGateway(input: GatewayOptions): Hono<GatewayEnv> {
  const options = activeOptions(input);
  if (options.registry.gameTestPartition && options.deployment !== "test")
    throw new Error("Game mount requires fixed Test");
  const { mount, productionGame } = options;
  const prod = productionDelivery(options);
  const staging = options.deployment === STAGING_ENV;
  if (staging && !stagingServicesAreIsolated(options.registry))
    throw new Error("Staging requires isolated synthetic services");
  const fixtureEnabled = gameFixtureEnabled(options.registry, options.deployment);
  if (fixtureEnabled && options.deployment === "staging" && options.registry.appDelivery?.length)
    throw new Error("The staging Game fixture cannot coexist with app delivery");
  const registry = fixtureEnabled ? gameFixtureRegistry(options.registry) : options.registry;
  const services = new Map(registry.products.map(({ name, serviceUrl }) => [name, serviceUrl]));
  const lane = checkLane(options, services);
  const motionService = services.get(MOTION_PRODUCT);
  if (
    mount &&
    (!motionService ||
      registry.products.some(
        (p) => p.serviceUrl && p.name !== MOTION_PRODUCT && !(lane && p.name === GAME_PRODUCT),
      ))
  )
    throw new Error("Motion mount requires Motion as the only enabled service");
  const design = designCloud(
    options,
    services.get(DESIGN_PRODUCT),
    options.upstreamTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS,
  );
  const { enabled: designEnabled, admitted: admittedDesign, admit: admitDesign } = design;
  if (options.designMachine && (options.deployment !== "test" || !designEnabled))
    throw new Error("Design machine acceptance requires fixed Test Design");
  const sharedSessionCookies = new Map(Object.entries(registry.sharedSessionCookies ?? {}));
  const isolatedCookies = new Map(Object.entries(registry.isolatedSessionCookiePrefixes ?? {}));
  const sharedCookieNames = new Set(sharedSessionCookies.values());
  const isolatedPrefixes = [...isolatedCookies.values()];
  const fetchUpstream = options.fetch ?? fetch;
  const fetchMcp = options.fetch ?? fetchWithHost;
  const timeoutMs = options.upstreamTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS;
  const oidc = gameOidc(options, timeoutMs);
  if (oidc) isolatedPrefixes.push(gameCookiePrefix);
  const app = new Hono<GatewayEnv>(options.gameSigning ? { getPath: gamePath } : {});
  if (options.responseHeaderHosts?.size)
    app.use(
      responseHeaders(
        options.responseHeaderHosts,
        registry.services?.auth,
        !!oidc || !!lane || !!productionGame,
        mount?.servicePrefix,
        !!lane || !!productionGame,
        !!options.designIssuer,
      ),
    );
  const routeContract = gatewayRouteContract(services, fixtureEnabled, options);
  const observation = options.deployment === "test" ? options.testSessionObservation : undefined;
  const controller =
    options.deployment === "test" && options.visitorConsent?.shared
      ? options.trafficDrillController
      : undefined;
  const verify = controller?.verify ?? observation?.verify;
  const observer = verify && createTestSessionObserver(verify);
  const observeIdentity = observer
    ? (request: Parameters<typeof observer>[0], eventTimeMs: number, gate?: SyntheticGate) =>
        observer(
          request,
          eventTimeMs,
          () => gate ?? observation?.gate(request, eventTimeMs) ?? { trustedSynthetic: false },
        )
    : undefined;
  const statisticsConsent = options.deployment === "test" ? options.statisticsConsent : undefined;
  const accountAudience =
    (prod || options.deployment === "test") && (productionGame || mount?.production)
      ? options.accountRollout
      : undefined;
  const releaseAudience =
    accountAudience ??
    (options.deployment === "test"
      ? (statisticsConsent?.audience ?? options.releaseAudience)
      : prod
        ? options.productionAudience
        : undefined);
  const audienceRequests = new WeakMap<Request, Request>();
  let visitorGate: ReturnType<typeof registerVisitorConsent>;
  if (options.designMachine) {
    const verifyMachine = options.designMachine;
    app.use(async (c, next) => {
      let denyReason: MachineDenyReason | undefined;
      const decision = await verifyMachine(c.req.raw, (reason) => {
        denyReason = reason;
      });
      if (decision === "unmatched") return next();
      const url = new URL(c.req.url);
      if (isDesignTestHost(c.req.raw)) url.protocol = "https:";
      const route = url.pathname === c.req.path ? designMachineRoute(url, c.req.method) : undefined;
      const allowed =
        decision === "admitted" &&
        !!route &&
        isDesignTestHost(c.req.raw) &&
        (route !== "game-fixture" || fixtureEnabled);
      console.log(
        JSON.stringify({
          event: "design_test_machine",
          decision: allowed ? "allow" : "deny",
          route: route ?? "outside-scope",
          ...(!allowed && {
            reason: decision === "denied" ? (denyReason ?? "verifier_denied") : "route_scope",
          }),
        }),
      );
      if (!allowed) return c.text("Forbidden", 403, NO_STORE);
      admittedDesign.add(c.req.raw);
      for (const name of Array.from(c.req.raw.headers.keys())) {
        if (name.startsWith("cf-access-") || name === "authorization" || name === "cookie")
          c.req.raw.headers.delete(name);
      }
      return next();
    });
  }
  app.use(async (c, next) => {
    if (
      statisticsConsent &&
      c.req.path === STATISTICS_CONSENT_PATH &&
      ["GET", "POST"].includes(c.req.method)
    )
      audienceRequests.set(
        c.req.raw,
        new Request(c.req.url, {
          method: c.req.method,
          headers: c.req.raw.headers,
          signal: c.req.raw.signal,
        }),
      );
    else if (
      releaseAudience &&
      (!accountAudience || c.env?.incoming?.headersDistinct.cookie?.length === 1) &&
      c.req.method === "GET" &&
      c.req.header("Sec-Fetch-Dest") === "document" &&
      acceptsHtml(c.req.header("Accept")) &&
      c.req.header("DNT") !== "1" &&
      c.req.header("Sec-GPC") !== "1"
    )
      audienceRequests.set(c.req.raw, c.req.raw.clone());
    const control = c.req.path === SYNTHETIC_SESSION_CONTROL_PATH;
    const handleDrill = options.isDraining?.() ? undefined : controller;
    const controlEligible =
      control &&
      c.req.method === "POST" &&
      new URL(c.req.url).pathname === SYNTHETIC_SESSION_CONTROL_PATH &&
      new URL(c.req.url).search === "";
    const gate = noteGatewayIngress(
      c,
      () => acceptsHtml(c.req.header("Accept")),
      routeContract,
      observeIdentity,
      handleDrill ? visitorGate : undefined,
      controlEligible,
    );
    let drillResponse: Response | undefined;
    if (handleDrill && c.req.path !== VISITOR_CONSENT_PATH) {
      try {
        drillResponse = await handleDrill.handle(
          c.req.raw,
          (await gate) ?? { trustedSynthetic: false },
          AbortSignal.timeout(500),
        );
      } catch {
        stripSyntheticSession(c.req.raw.headers);
        if (control) drillResponse = c.text("Unavailable", 503, NO_STORE);
      }
      if (drillResponse?.status === 404 && !control) noteGatewayDrillFault(c, !!options.shellDir);
      if (control && !drillResponse) drillResponse = c.text("404 Not Found", 404, NO_STORE);
    } else if (options.deployment === "test") {
      stripSyntheticSession(c.req.raw.headers);
      if (control && !controller) drillResponse = c.text("404 Not Found", 404, NO_STORE);
    }
    const permitted = (pair: string) =>
      (c.req.path === VISITOR_CONSENT_PATH || !reservedVisitorCookie(cookieName(pair))) &&
      (c.req.path === STATISTICS_CONSENT_PATH || !statisticsCookie(pair));
    filterCookies(c.req.raw.headers, permitted);
    if (c.req.path !== VISITOR_CONSENT_PATH) stripSyntheticConsentHeader(c.req.raw.headers);
    if (drillResponse) c.res = drillResponse;
    else await next();
    const cookies = c.res.headers.getSetCookie();
    const allowed = cookies.filter(permitted);
    if (allowed.length !== cookies.length) {
      c.res.headers.delete("set-cookie");
      for (const cookie of allowed) c.res.headers.append("set-cookie", cookie);
    }
    const requestId = gatewayRequestId(c);
    if (requestId) c.header("X-OD-Request-Id", requestId);
    if (options.releaseId) c.header(RELEASE_HEADER, options.releaseId);
    if (c.error) c.header("Cache-Control", NO_STORE["Cache-Control"]);
  });
  const game =
    lane || productionGame
      ? ogsdApiHandler(options, timeoutMs)
      : (oidc ?? mountedGame(options, timeoutMs));
  app.notFound((c) => {
    noteGatewayRoute(c, "unmatched");
    return c.text("404 Not Found", 404, NO_STORE);
  });
  app.use(async (c, next) => {
    if (SOURCE_MAP_PATH.test(c.req.path)) return c.notFound();
    return next();
  });
  const campaigns = campaignSource(options.campaignsPath, options.campaignClock, options.releaseId);
  const fallback = options.localRouting ? options.localRouting.product : migration.product;
  const prefixes = options.localRouting?.prefixes ?? migration.prefixes;
  const published = publishRegistry(registry, options.localRouting?.product);
  const publicRegistry = productionGameRegistry(published, productionGame, options.deployment);
  const gameRegistry = lane && mount ? separateGame(published, mount) : undefined;
  if (mount) mountRegistry(publicRegistry, mount);
  if (oidc) publicRegistry.gameTestOidc = true;
  if (options.sharedDesign) publicRegistry.shellAssetPrefix = designShell;
  const registryWithoutDesign = designEnabled
    ? {
        ...publicRegistry,
        products: publicRegistry.products.filter(({ name }) => name !== DESIGN_PRODUCT),
      }
    : publicRegistry;
  const catalogueRead = (c: Context<GatewayEnv>) =>
    routeContract.gameCatalogue?.matches(c.req.method, new URL(c.req.url).pathname);
  const isPageNavigation = (c: Context<GatewayEnv>) =>
    !!options.shellDir &&
    c.req.method === "GET" &&
    c.req.header("Sec-Fetch-Dest") === "document" &&
    acceptsHtml(c.req.header("Accept")) &&
    !catalogueRead(c) &&
    !gatewayOwnsPath(c.req.path, prefixes) &&
    !migration.paths.includes(c.req.path);
  const unavailableDocument = withReleaseMeta(unavailablePage, options.releaseId);
  app.use(async (c, next) => {
    if (design.invalid(c.env?.incoming?.url)) return c.text("Bad Request", 400, NO_STORE);
    if (
      !designEnabled ||
      (!options.sharedDesign &&
        !isDesignTestPath(c.req.path) &&
        !isDesignTestPath(new URL(c.req.url).pathname))
    )
      return next();
    if (!design.eligible(c)) return c.text("404 Not Found", 404, NO_STORE);
    if (!(await admitDesign(c))) return c.text("Forbidden", 403, NO_STORE);
    return next();
  });
  registerPreviewRoutes(
    app,
    options.deployment ?? "",
    options.prPreview,
    options.prFrontendPreview,
  );
  app.get(HEALTH_PATH, (c) => {
    noteGatewayRoute(c);
    return c.json({ ok: true });
  });
  app.get(READY_PATH, (c) => {
    noteGatewayRoute(c);
    c.header("Cache-Control", "no-store");
    if (options.isShuttingDown?.() || options.isDraining?.()) {
      c.header("Connection", "close");
      return c.json({ ok: false }, 503);
    }
    return c.json({ ok: true });
  });
  app.use(async (c, next) => {
    if (!options.isDraining?.()) return next();
    noteGatewayRoute(c, "gateway.draining");
    c.header("Connection", "close");
    if (isPageNavigation(c)) return c.html(unavailableDocument, 503, NO_STORE);
    return c.json({ error: "gateway_draining" }, 503, NO_STORE);
  });

  if (mount && motionService)
    app.use(mountedService(mount, motionService, options.fetch, (c) => forward(c, MOTION_PRODUCT)));
  app.all(STATISTICS_CONSENT_PATH, async (c) => {
    noteGatewayRoute(c);
    const original = audienceRequests.get(c.req.raw);
    return statisticsConsent && original
      ? statisticsConsent.choice(original)
      : c.body(null, 404, NO_STORE);
  });
  visitorGate = registerVisitorConsent(
    app,
    options.deployment ?? "",
    options.visitorConsent?.shared && !controller ? undefined : options.visitorConsent,
  );

  if (staging && (options.motionStore || registry.motionDelivery || options.appStore))
    throw new Error("Staging requires packaged Motion and isolated App archives");
  const store = options.motionStore;
  const motion =
    registry.motionDelivery && store && options.shellDir
      ? motionStartupReader(store, options.shellDir, publicRegistry, options.motionPointer)
      : undefined;
  if (options.motionPointer && !registry.motionDelivery)
    throw new Error("DynamoDB pointers require motionDelivery: import-map in the registry");
  const deliveries = archiveProducts(options, prod, Boolean(motion));
  const readers = new Map<string, ReturnType<typeof motionStartupReader>>();
  if (motion) readers.set(MOTION_PRODUCT, motion);
  function registerStore(name: string, serve: (c: Context<GatewayEnv>) => Promise<Response>) {
    app.get(`${appReleasePath(name)}*`, async (c) => {
      if (name === DESIGN_PRODUCT && !admittedDesign.has(c.req.raw))
        return c.text("Forbidden", 403, NO_STORE);
      noteGatewayRoute(c, name === MOTION_PRODUCT ? undefined : "shell.asset", name);
      const response = await serve(c);
      if (response.status === 404) noteGatewayRoute(c, "unmatched");
      return response;
    });
  }
  if (store) registerStore(MOTION_PRODUCT, (c) => serveMotionFile(c, store));
  const appPrefix = prod ? production.prefix : staging ? STAGING_APP_ARCHIVE_PREFIX : undefined;
  const remoteEnabled = prod || staging || options.deployment === "test";
  for (const name of deliveries) {
    const pointer =
      name === MOTION_PRODUCT ? options.motionPointer : options.appPointers?.get(name);
    const { appStore, appArchive, shellDir } = options;
    if (staging && (name !== GAME_PRODUCT || !appArchive || appStore || !pointer || !shellDir))
      throw new Error("Staging App delivery requires the isolated Game archive");
    if (!remoteEnabled || !pointer || !shellDir || Boolean(appStore) === Boolean(appArchive))
      throw new Error(
        "App pointer delivery requires Test, a reader, exactly one app store and shell directory",
      );
    const productRegistry = name === GAME_PRODUCT && gameRegistry ? gameRegistry : publicRegistry;
    if (appArchive) {
      const remote = appArtifactArchive(
        appArchive,
        name,
        appPrefix,
        options.productionKeys,
        options.designIssuer ? options.designFrames : undefined,
      );
      readers.set(
        name,
        motionStartupReader(
          remote.read,
          shellDir,
          productRegistry,
          pointer,
          name,
          prod ? "prod" : staging ? STAGING_ENV : undefined,
          prod ? options.releaseId : undefined,
          Boolean(accountAudience),
        ),
      );
      registerStore(name, remote.serve);
    } else if (appStore) {
      const root = join(appStore, name);
      readers.set(name, motionStartupReader(root, shellDir, productRegistry, pointer, name));
      registerStore(name, (c) => serveMotionFile(c, root, name));
    }
  }
  app.get(REGISTRY_PATH, async (c) => {
    noteGatewayRoute(c);
    return c.json((await admitDesign(c)) ? publicRegistry : registryWithoutDesign, 200, NO_STORE);
  });
  if (fixtureEnabled && !options.shellDir)
    throw new Error("The Game Test fixture requires the shell");
  if (fixtureEnabled)
    app.get(GAME_FIXTURE_MODULE, (c) => {
      noteGatewayRoute(c, undefined, GAME_PRODUCT);
      return gameFixtureModule();
    });
  if (options.deployment === "test") {
    const decide = options.testFeature;
    const service =
      decide?.evaluate && decide.revision
        ? { evaluate: decide.evaluate, revision: decide.revision }
        : undefined;
    registerFeatureOfrep(
      app,
      service,
      statisticsConsent?.audience,
      options.featureTiming,
      options.isDraining,
    );
    app.get(FEATURE_PROBE_PATH, async (c) => {
      noteGatewayRoute(c);
      c.header("Deprecation", "@1796960000");
      return c.json(
        decide ? await decide(c.req.raw) : { value: false, reason: "DISABLED" },
        200,
        NO_STORE,
      );
    });
  }
  app.get(CAMPAIGNS_PATH, async (c) => {
    noteGatewayRoute(c);
    const { document, etag, serverTime } = await campaigns();
    c.header("Cache-Control", `public, max-age=${CAMPAIGNS_TTL_MS / 1000}`);
    c.header("ETag", etag);
    c.header("Date", serverTime.toUTCString());
    const validators =
      c.req
        .header("If-None-Match")
        ?.split(",")
        .map((tag) => tag.trim()) ?? [];
    if (validators.some((tag) => tag === "*" || tag.replace(/^W\//u, "") === etag.slice(2))) {
      return c.body(null, 304);
    }
    return c.json(document);
  });
  async function forward(c: Context<GatewayEnv>, product: string | undefined): Promise<Response> {
    if (!product) return c.json({ error: "product_disabled" }, 404, NO_STORE);
    const serviceUrl = services.get(product);
    if (!serviceUrl) return c.json({ error: "product_disabled", product }, 404, NO_STORE);
    if (product === DESIGN_PRODUCT && !admittedDesign.has(c.req.raw))
      return c.text("Forbidden", 403, NO_STORE);
    noteGatewayRoute(c, undefined, product);
    if (fixtureEnabled && product === GAME_PRODUCT && serviceUrl === GAME_FIXTURE_ORIGIN)
      return gameFixtureResponse(c.req.raw);
    const catalogue = product === GAME_PRODUCT && catalogueRead(c);
    if (catalogue && routeContract.gameCatalogue?.anonymous)
      return readFixedCatalogue(c, serviceUrl, fetchMcp, timeoutMs);
    if (product === GAME_PRODUCT && registry.gameTestPartition) return game(c);
    if (product === DESIGN_PRODUCT && design.forward) return design.forward(c);
    noteProxyTarget(c, product);
    const allowedSharedCookie = sharedSessionCookies.get(product);
    const isolatedPrefix = isolatedCookies.get(product);
    const incoming = new URL(c.req.url);
    const permitsIsolatedCookie = (pair: string) => {
      const name = cookieName(pair);
      if (catalogue && !isolatedPrefix) return pair.includes("=") && name === allowedSharedCookie;
      return isolatedPrefix
        ? pair.includes("=") && name.startsWith(isolatedPrefix)
        : !isolatedPrefixes.some((prefix) => name.startsWith(prefix));
    };

    const target = new URL(serviceUrl);
    const prefix = target.pathname.replace(/\/+$/, "");
    const path = mount ? motionServicePath(incoming.pathname, mount) : incoming.pathname;
    if (!path) return c.notFound();
    target.pathname = prefix + path;
    target.search = incoming.search;

    const deadline = new AbortController();
    const signal = AbortSignal.any([c.req.raw.signal, deadline.signal]);
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    let response: Response;
    try {
      signal.throwIfAborted();
      response = await proxy(target, {
        raw: c.req.raw,
        redirect: "manual",
        signal,
        customFetch(request) {
          const external = mount ? new URL(mount.exitOrigin) : incoming;
          if (mount) external.pathname = path;
          setForwardedHeaders(request.headers, external, c.env?.incoming?.socket.remoteAddress);
          stripPrPreviewRequest(request.headers);
          if (statisticsConsent) {
            request.headers.delete("cf-access-jwt-assertion");
            request.headers.delete("cf-access-authenticated-user-email");
            filterCookies(
              request.headers,
              (pair) => cookieName(pair).toLowerCase() !== "cf_authorization",
            );
          }
          request.headers.delete("x-od-statistics-choice");
          request.headers.delete("x-od-statistics-revision");
          const requestId = gatewayRequestId(c);
          if (requestId) request.headers.set("X-OD-Request-Id", requestId);
          if (product === DESIGN_PRODUCT) {
            designTestHeaders(request.headers, design.local ? incoming : undefined);
            return fetchUpstream(request);
          }
          if (catalogue || sharedCookieNames.size || isolatedPrefixes.length) {
            filterCookies(request.headers, (pair) => {
              const name = cookieName(pair);
              return (
                permitsIsolatedCookie(pair) &&
                (name === allowedSharedCookie || !sharedCookieNames.has(name))
              );
            });
          }
          if (mount && (!options.fetch || prod || mount.production || mount.testOverlay))
            return (options.fetch ?? fetchWithHost)(request, { progress: () => timer.refresh() });
          return request.headers.has("host") ? fetchMcp(request) : fetchUpstream(request);
        },
      });
    } catch {
      noteUpstreamResponse(c, null);
      const status = deadline.signal.aborted ? 504 : 502;
      if (isPageNavigation(c)) return c.html(unavailableDocument, status, NO_STORE);
      const error = status === 504 ? "upstream_timeout" : "upstream_unavailable";
      return c.json({ error, product }, status, NO_STORE);
    } finally {
      // Once headers arrive, the client signal alone governs the response stream.
      clearTimeout(timer);
    }

    noteUpstreamResponse(c, response);
    stripPrPreviewResponse(response.headers);
    if (catalogue || product === DESIGN_PRODUCT) response.headers.delete("set-cookie");
    if (mount) {
      if (response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream"))
        response.headers.set("X-Accel-Buffering", "no");
      mountLocation(response.headers, target, mount);
    } else {
      scopeCookies(
        response.headers,
        incoming.pathname,
        prefix,
        allowedSharedCookie,
        permitsIsolatedCookie,
        product === GAME_PRODUCT && isGameAuthPath(incoming.pathname)
          ? GAME_AUTH_PREFIX
          : undefined,
      );
      rewriteLocation(response.headers, target, prefix, incoming);
    }
    if (catalogue || (isolatedPrefix && !mount?.production))
      response.headers.set("Cache-Control", "private, no-store");
    response.headers.delete(RELEASE_HEADER);
    return response;
  }
  if (productionGame) app.all(ogsdApi + "/*", game);
  if (lane || productionGame === "paired") app.all(ogsdDual + ogsdApi + "/*", game);
  if (routeContract.gameCatalogue)
    app.get(GAME_CATALOGUE_ROUTE, (c) =>
      catalogueRead(c) ? forward(c, GAME_PRODUCT) : c.notFound(),
    );
  app.all(`${API_PATH}/:product/*`, (c) => {
    const product = c.req.param("product");
    if (!services.has(product) && LEGACY_API_SEGMENTS.has(product)) return forward(c, fallback);
    return forward(c, product);
  });
  app.all(`${API_PATH}/*`, (c) => forward(c, undefined));
  if (services.get(GAME_PRODUCT))
    app.all(`${GAME_AUTH_PREFIX}/*`, (c, next) =>
      isGameAuthPath(new URL(c.req.url).pathname) ? forward(c, GAME_PRODUCT) : next(),
    );
  for (const prefix of new Set([...SERVICE_PREFIXES, ...prefixes]))
    app.all(`${prefix}/*`, (c) => proxyResource(c.req.raw, () => forward(c, fallback)));
  app.all(INSTALL_PATH, (c) => forward(c, fallback));
  if (!options.localRouting && !productionGame) {
    for (const path of migration.paths) app.all(path, (c) => forward(c, fallback));
    const motionEnabled = Boolean(services.get(migration.product));
    const gameEnabled = Boolean(services.get(GAME_PRODUCT));
    if (motionEnabled || gameEnabled)
      for (const path of ["/game/*", "/studios/game/*"])
        app.get(path, (c, next) =>
          serveGameRequest(
            c,
            next,
            gameEnabled,
            Boolean(options.shellDir),
            acceptsHtml(c.req.header("Accept")),
            motionEnabled ? () => forward(c, fallback) : undefined,
          ),
        );
  }
  if (options.shellDir) {
    const headers = {
      ...options.shellHeaders,
      motionEditorPreload: options.motionEditorPreload,
      testGamePreview: Boolean(registry.gameTestPartition && !options.gameSigning),
      assetArchive: options.assetArchive,
      releaseId: options.releaseId,
      ...(releaseAudience && {
        releaseAudience: documentAudience(releaseAudience, audienceRequests),
      }),
    };
    const gameReader = readers.get(GAME_PRODUCT);
    if (gameRegistry && gameReader) {
      readers.delete(GAME_PRODUCT);
      app.get(
        ogsdBase + "/*",
        serveShell(
          options.shellDir,
          gameRegistry,
          campaigns,
          { ...headers, requirePointer: true },
          new Map([[GAME_PRODUCT, gameReader]]),
        ),
      );
    }
    const fullShell = serveShell<GatewayEnv>(
      options.shellDir,
      publicRegistry,
      campaigns,
      {
        ...headers,
        requirePointer: Boolean(options.motionPointer || (!lane && registry.appDelivery?.length)),
      },
      readers,
    );
    const otherReaders = new Map([...readers].filter(([name]) => name !== DESIGN_PRODUCT));
    const ordinaryShell = designEnabled
      ? serveShell<GatewayEnv>(
          options.shellDir,
          registryWithoutDesign,
          campaigns,
          { ...headers, requirePointer: otherReaders.size > 0 },
          otherReaders,
        )
      : fullShell;
    app.get("*", async (c, next) => ((await admitDesign(c)) ? fullShell : ordinaryShell)(c, next));
  }

  return mount ? mountedGateway(app, mount) : app;
}

function statisticsCookie(pair: string) {
  return cookieName(pair).toLowerCase() === STATISTICS_CONSENT_COOKIE.toLowerCase();
}
