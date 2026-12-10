import redirectTable from "../../../registry/redirects.json" with { type: "json" };
import migration from "../../../registry/migration.json" with { type: "json" };
import { CAMPAIGNS_PATH } from "../../../registry/campaign-schema.ts";
import { FEATURE_PROBE_PATH } from "../../../registry/feature-probe.ts";
import { MOTION_RELEASES_PATH } from "../../../registry/motion-delivery.ts";
import { isPrPreviewPath, PR_PREVIEW_PATH } from "../../../registry/pr-preview.ts";
import { isShellPage } from "../../../registry/shell-routes.ts";

const exactRoutes = new Map([
  ["/healthz", "gateway.health"],
  ["/readyz", "gateway.ready"],
  ["/__od/registry", "gateway.registry"],
  [CAMPAIGNS_PATH, "gateway.campaigns"],
  [FEATURE_PROBE_PATH, "gateway.feature"],
  ["/install.md", "proxy.install"],
  ["/mcp", "proxy.mcp"],
]);

const proxyRoutes = new Map([
  ["/api/:product/*", "proxy.api"],
  ["/api/*", "proxy.api_fallback"],
  ["/auth/*", "proxy.auth"],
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

const documents = redirectTable.sections
  .filter(({ product }) => product === migration.product)
  .flatMap(({ rules }) => rules.flatMap(({ from, to }) => [from, to]))
  .filter((path) => path !== "/")
  .map((path) => {
    const splat = path.endsWith("/*");
    const segments = path.replace(/(?:\/\*|\/)$/u, "").split("/");
    const pattern = segments
      .map((segment) =>
        segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^$(){}|[\]\\]/gu, "\\$&"),
      )
      .join("/");
    return new RegExp(`^${pattern}${splat ? "(?:/.*)?" : "/?"}$`, "iu");
  });
const legacyApiSegments = new Set(migration.legacyApiSegments);
const products = new Set(redirectTable.sections.map(({ product }) => product));

export function boundedProduct(product: string) {
  return products.has(product) ? product : "other";
}

function namespace(path: string, knownDocument: boolean) {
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
  if (knownDocument || first === migration.product) return "motion_web";
  if (
    path.startsWith(MOTION_RELEASES_PATH) ||
    first === "assets" ||
    migration.prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
  )
    return "assets";
  if (exactRoutes.has(path) || first === "__od" || isShellPage(path)) return "shell";
  return "other_unmatched";
}

export function routeIntent(path: string, method: string | undefined, html = false) {
  const knownDocument =
    path.toLowerCase() === "/motion" || documents.some((pattern) => pattern.test(path));
  const group = namespace(path, knownDocument);
  const readable = method === "GET" || method === "HEAD";
  const exact = exactRoutes.get(path) ?? (path === "/mcp/" ? "proxy.mcp" : undefined);
  const gameProxy =
    /^\/game(?:\/|$)/iu.test(path) || (!html && /^\/studios\/game(?:\/|$)/iu.test(path));
  const expected =
    (readable || exact?.startsWith("proxy.") ? exact : undefined) ??
    (readable && gameProxy
      ? "proxy.game"
      : readable && (knownDocument || isShellPage(path))
        ? "shell.document"
        : null);
  const product =
    ["motion_api", "motion_web", "auth", "mcp", "oauth"].includes(group) ||
    path.startsWith(MOTION_RELEASES_PATH)
      ? migration.product
      : group === "product_api"
        ? "other"
        : "none";
  return {
    route_contract_version: 1,
    route_namespace: group,
    expected_route_id: expected,
    product,
  };
}

export type SpecialRoute =
  | "shell.document"
  | "shell.asset"
  | "gateway.draining"
  | "preview.frontend"
  | "unmatched";

export function matchedRoute(template: string, override?: SpecialRoute) {
  if (override === "unmatched")
    return { route_id: "unmatched", route_template: null, route_matched: false };
  if (override)
    return {
      route_id: override,
      route_template: override === "preview.frontend" ? `${PR_PREVIEW_PATH}/*` : "/*",
      route_matched: true,
    };
  const route = exactRoutes.get(template) ?? proxyRoutes.get(template);
  return route
    ? { route_id: route, route_template: template, route_matched: true }
    : { route_id: "unmatched", route_template: null, route_matched: false };
}
