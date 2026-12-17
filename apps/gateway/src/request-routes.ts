import { gameTestSite } from "./ogsd.ts";
import { isProductRoute } from "@opendesignai/contracts";
import { extname } from "node:path";
import redirectTable from "../../../registry/redirects.json" with { type: "json" };
import migration from "../../../registry/migration.json" with { type: "json" };
import { CAMPAIGNS_PATH } from "../../../registry/campaign-schema.ts";
import { GAME_PRODUCT, GAME_AUTH_PREFIX, isGameAuthPath } from "../../../registry/game-routing.ts";
import { gameRequest } from "./game-document.ts";
import type { GatewayOptions } from "./app.ts";
import { fixedGame, GAME_TEST_SERVICE } from "./game-mount.ts";
import {
  GAME_CATALOGUE_ROUTE,
  isFixedCatalogueRead,
  isGameCatalogueRead,
} from "./game-catalogue.ts";
import { GAME_FIXTURE_MODULE, GAME_FIXTURE_ORIGIN } from "../../../registry/game-fixture.ts";
import { OFREP_BULK_PATH, FEATURE_EVENTS_PATH } from "../../../registry/feature-protocol.ts";
import { FEATURE_PROBE_PATH } from "../../../registry/feature-probe.ts";
import { MOTION_RELEASES_PATH } from "../../../registry/motion-delivery.ts";
import { isPrPreviewPath, PR_PREVIEW_PATH } from "../../../registry/pr-preview.ts";
import { LEGACY_ASSETS_PAGE, SHELL_ASSET_PATH } from "../../../registry/shell-assets.ts";
import { motionExitAliases, motionMount } from "../../../registry/shell-mount.ts";
import { isShellPage } from "../../../registry/shell-routes.ts";
import { STATISTICS_CONSENT_PATH } from "../../../registry/statistics-consent.ts";
import { VISITOR_CONSENT_PATH } from "../../../registry/visitor-consent.ts";
import { SOURCE_MAP_PATH } from "../../../registry/source-maps.ts";

const exactRoutes = new Map([
  ["/healthz", "gateway.health"],
  ["/readyz", "gateway.ready"],
  ["/__od/registry", "gateway.registry"],
  [CAMPAIGNS_PATH, "gateway.campaigns"],
  [FEATURE_PROBE_PATH, "gateway.feature"],
  [OFREP_BULK_PATH, "gateway.feature_bulk"],
  [FEATURE_EVENTS_PATH, "gateway.feature_events"],
  [VISITOR_CONSENT_PATH, "gateway.visitor_consent"],
  [STATISTICS_CONSENT_PATH, "gateway.statistics_consent"],
  [GAME_FIXTURE_MODULE, "gateway.game_fixture"],
  ["/install.md", "proxy.install"],
  ["/mcp", "proxy.mcp"],
]);
const legacyApiSegments = new Set(migration.legacyApiSegments);
const products = new Set([GAME_PRODUCT, ...redirectTable.sections.map(({ product }) => product)]);
type GameRouting = "legacy" | "native" | "none";
interface RouteContract {
  motion: boolean;
  game: GameRouting;
  gameFixture?: boolean;
  gameCatalogue?: { matches: typeof isGameCatalogueRead; anonymous: boolean } | undefined;
  enabledProducts?: readonly string[];
}

export function gatewayRouteContract(
  services: ReadonlyMap<string, string | undefined>,
  gameFixture = false,
  options?: Pick<GatewayOptions, "registry" | "gameSigning">,
): RouteContract {
  const motion = Boolean(services.get(migration.product));
  const game = services.get(GAME_PRODUCT);
  function catalogue() {
    if (!game || gameFixture || new URL(game).origin === GAME_FIXTURE_ORIGIN) return;
    if (
      options?.registry.gameTestPartition &&
      !gameTestSite(options.registry.gameTestPartition) &&
      !options.gameSigning &&
      (game === GAME_TEST_SERVICE || game === fixedGame)
    )
      return { matches: isFixedCatalogueRead, anonymous: true };
    if (options?.registry.gameCatalogueOwner === GAME_PRODUCT)
      return { matches: isGameCatalogueRead, anonymous: false };
  }
  return {
    motion,
    gameFixture,
    gameCatalogue: catalogue(),
    enabledProducts: [...services].filter(([, service]) => Boolean(service)).map(([name]) => name),
    game: game ? "native" : motion ? "legacy" : "none",
  };
}

function templatePattern(path: string, insensitive: boolean) {
  const splat = path.endsWith("/*");
  const pattern = path
    .replace(/(?:\/\*|\/)$/u, "")
    .split("/")
    .map((segment) =>
      segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^$(){}|[\]\\]/gu, "\\$&"),
    )
    .join("/");
  return new RegExp(`^${pattern}${splat ? "(?:/.*)?" : "/?"}$`, insensitive ? "iu" : "u");
}
const legacyDocuments = redirectTable.sections.flatMap(({ rules }) =>
  rules.filter(({ from }) => from !== "/").map(({ from }) => templatePattern(from, true)),
);
const productDocuments = redirectTable.sections.flatMap(({ rules }) =>
  rules.map(({ to }) => templatePattern(to, false)),
);

export function isMountedMotionDocument(path: string) {
  return (
    motionExitAliases.test(path) ||
    path === motionMount.mountBase + "/motion" ||
    path === motionMount.mountBase + "/motion/" ||
    productDocuments.some((pattern) => pattern.test(path))
  );
}

const gameFamily = /^\/(?:game|studios\/game)(?:\/|$)/iu;
const legacyAsset = (path: string) =>
  migration.paths.includes(path) ||
  migration.prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
const documentPatterns = [...productDocuments, ...legacyDocuments];
const recognizedDocument = (path: string, motion = true) =>
  motion && documentPatterns.some((pattern) => pattern.test(path));

function namespace(path: string, nativeGame: boolean, otherProduct: boolean) {
  const [, first = "", second = ""] = path.toLowerCase().split("/", 3);
  if (
    first === "motion-api" ||
    (first === "api" && (second === migration.product || legacyApiSegments.has(second)))
  )
    return "motion_api";
  if (first === "api") return "product_api";
  if (first === "mcp" || first === "mcp-ui" || path === "/install.md") return "mcp";
  if (first === "oauth" || first === ".well-known") return "oauth";
  if (first === "auth" || first === "connect") return "auth";
  if (isPrPreviewPath(path)) return "preview";
  if (otherProduct) return "product_web";
  if (gameFamily.test(path)) return nativeGame ? "product_web" : "motion_web";
  if (
    path.startsWith(MOTION_RELEASES_PATH) ||
    legacyAsset(path) ||
    (SHELL_ASSET_PATH.test(path) && !LEGACY_ASSETS_PAGE.test(path))
  )
    return "assets";
  if (first === migration.product || recognizedDocument(path)) return "motion_web";
  if (exactRoutes.has(path) || first === "__od" || isShellPage(path)) return "shell";
  return "other_unmatched";
}

export function boundedProduct(product: string) {
  return products.has(product) ? product : "other";
}

export function isVersionedModelBookmark(path: string) {
  return (
    /^\/(?:models|model-hub)\//i.test(path) &&
    !/\/%2e/i.test(path) &&
    /\d\.\d+(?:[-_][\w-]+)?\/?$/.test(path)
  );
}

export function routeIntent(
  path: string,
  method: string | undefined,
  html = false,
  documentPath = path,
  { motion, game, gameFixture, gameCatalogue, enabledProducts }: RouteContract = {
    motion: true,
    game: "legacy",
  },
) {
  if (gameCatalogue?.matches(method, documentPath)) {
    return {
      route_contract_version: 1,
      route_namespace: "product_api",
      expected_route_id: "proxy.game_catalogue",
      product: GAME_PRODUCT,
    };
  }
  const gameRoute = gameRequest(documentPath, game === "native", html);
  const nativeGame = gameRoute.game;
  const gameAuth = game === "native" && isGameAuthPath(documentPath);
  const otherProduct = enabledProducts?.find(
    (name) =>
      name !== migration.product && name !== GAME_PRODUCT && isProductRoute(name, documentPath),
  );
  const group = namespace(path, nativeGame, Boolean(otherProduct));
  const readable = method === "GET" || method === "HEAD";
  const registered =
    (gameAuth ? "proxy.game_auth" : undefined) ??
    exactRoutes.get(path) ??
    (path === "/mcp/" ? "proxy.mcp" : migration.paths.includes(path) ? "proxy.legacy" : undefined);
  const exact =
    (!motion && !gameAuth && registered?.startsWith("proxy.")) ||
    (path === GAME_FIXTURE_MODULE && !gameFixture)
      ? undefined
      : registered;
  const gameProxy =
    motion &&
    !gameRoute.document &&
    (/^\/game(?:\/|$)/u.test(path) || (!html && /^\/studios\/game(?:\/|$)/u.test(path)));
  const registeredProduct = enabledProducts?.some(
    (name) => name !== GAME_PRODUCT && isProductRoute(name, documentPath),
  );
  const productDocument =
    method === "GET" &&
    html &&
    (registeredProduct || (motion && isVersionedModelBookmark(documentPath)));
  const documentEligible =
    !path.includes("/.") &&
    !(gameRoute.document && /%2f|%5c/iu.test(documentPath)) &&
    (!extname(path) || productDocument) &&
    (!SHELL_ASSET_PATH.test(path) || LEGACY_ASSETS_PAGE.test(path));
  const knownDocument =
    documentEligible &&
    (isShellPage(documentPath) ||
      (!documentPath.includes("//") &&
        (recognizedDocument(documentPath, motion) || nativeGame || otherProduct)) ||
      (motion && documentPath === "/motion"));
  const exactEligible =
    path === VISITOR_CONSENT_PATH || path === OFREP_BULK_PATH
      ? method === "POST"
      : path === STATISTICS_CONSENT_PATH
        ? method === "GET" || method === "POST"
        : readable || exact?.startsWith("proxy.");
  const expected = SOURCE_MAP_PATH.test(path)
    ? null
    : ((exactEligible ? exact : undefined) ??
      (readable && gameProxy ? "proxy.game" : readable && knownDocument ? "shell.document" : null));
  const product =
    group === "product_web" || gameAuth || (gameFixture && path === GAME_FIXTURE_MODULE)
      ? otherProduct
        ? boundedProduct(otherProduct)
        : GAME_PRODUCT
      : ["motion_api", "motion_web", "auth", "mcp", "oauth"].includes(group) ||
          path.startsWith(MOTION_RELEASES_PATH) ||
          legacyAsset(path)
        ? migration.product
        : group === "product_api"
          ? boundedProduct(path.split("/", 3)[2] ?? "")
          : "none";
  return {
    route_contract_version: 1,
    route_namespace: group,
    expected_route_id: expected,
    product,
  };
}

const proxyRoutes = new Map([
  [GAME_CATALOGUE_ROUTE, "proxy.game_catalogue"],
  ["/api/:product/*", "proxy.api"],
  ["/api/*", "proxy.api_fallback"],
  ["/auth/*", "proxy.auth"],
  [`${GAME_AUTH_PREFIX}/*`, "proxy.game_auth"],
  ["/mcp/*", "proxy.mcp"],
  ["/oauth/*", "proxy.oauth"],
  ["/connect/*", "proxy.connect"],
  ["/.well-known/*", "proxy.discovery"],
  ["/mcp-ui/*", "proxy.mcp_ui"],
  ["/game/*", "proxy.game"],
  ["/studios/game/*", "proxy.game"],
  [`${MOTION_RELEASES_PATH}*`, "motion.release_asset"],
  ...migration.prefixes.map((prefix) => [`${prefix}/*`, "proxy.legacy"] as const),
  ...migration.paths.map((path) => [path, "proxy.legacy"] as const),
]);

const specialTemplates = {
  "mount.session": "/motion/_shell/session",
  "mount.logout": "/motion/_shell/logout",
  "mount.me": "/motion/_svc/auth/me",
  "mount.repair": "/motion/_svc/auth/logout",
  "mount.login": "/motion/_svc/auth/login",
  "mount.callback": "/motion/_svc/auth/callback",
  "mount.complete": "/motion/_svc/auth/silent-complete",
  "mount.summary": "/motion/_svc/motion-api/account/summary",
  "mount.open": "/motion/_svc/motion-api/preview/open",
  "mount.workspace": "/motion/_svc/motion-api/account/workspaces/switch",
  "shell.document": "/*",
  "shell.asset": "/*",
  "gateway.draining": "/*",
  "preview.frontend": `${PR_PREVIEW_PATH}/*`,
  unmatched: null,
} as const;
export type SpecialRoute = keyof typeof specialTemplates;

export function matchedRoute(template: string, override?: SpecialRoute) {
  const id = override ?? exactRoutes.get(template) ?? proxyRoutes.get(template) ?? "unmatched";
  return {
    route_id: id,
    route_template: override ? specialTemplates[override] : id === "unmatched" ? null : template,
    route_matched: id !== "unmatched",
  };
}

const matchedRouteIds = new Set([
  ...exactRoutes.values(),
  ...proxyRoutes.values(),
  ...Object.keys(specialTemplates),
]);
export function boundedRouteId(id: string) {
  return matchedRouteIds.has(id) ? id : "unmatched";
}
