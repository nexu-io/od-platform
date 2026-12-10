import redirectTable from "../../../registry/redirects.json" with { type: "json" };
import migration from "../../../registry/migration.json" with { type: "json" };
import { CAMPAIGNS_PATH } from "../../../registry/campaign-schema.ts";
import { FEATURE_PROBE_PATH } from "../../../registry/feature-probe.ts";
import { MOTION_RELEASES_PATH } from "../../../registry/motion-delivery.ts";
import { isPrPreviewPath } from "../../../registry/pr-preview.ts";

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
  ...migration.prefixes.map((prefix) => [`${prefix}/*`, "proxy.legacy"] as const),
  ...migration.paths.map((path) => [path, "proxy.legacy"] as const),
]);

const documentPatterns = redirectTable.sections
  .filter(({ product }) => product === migration.product)
  .flatMap(({ rules }) => rules.flatMap(({ from, to }) => [from, to]))
  .filter((path) => !path.includes("*") && path !== "/")
  .map((path) => new RegExp(`^${path.replace(/:[a-zA-Z]+/gu, "[a-zA-Z0-9_~-]+")}/?$`, "u"));
const legacyApiSegments = new Set(migration.legacyApiSegments);

function namespace(path: string, knownDocument: boolean) {
  const [, first = "", second = ""] = path.split("/", 3);
  if (
    first === "motion-api" ||
    (first === "api" && (second === migration.product || legacyApiSegments.has(second)))
  )
    return "motion_api";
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
  if (exactRoutes.has(path) || first === "__od" || first === "settings" || path === "/")
    return "shell";
  return "other_unmatched";
}

export function routeIntent(path: string, method: string | undefined) {
  const knownDocument =
    path === "/motion" ||
    path === "/motion/" ||
    documentPatterns.some((pattern) => pattern.test(path));
  const group = namespace(path, knownDocument);
  const readable = method === "GET" || method === "HEAD";
  const exact = exactRoutes.get(path);
  const expected =
    (readable || exact?.startsWith("proxy.") ? exact : undefined) ??
    (readable && (knownDocument || path === "/" || path === "/settings") ? "shell.document" : null);
  const product = ["motion_api", "motion_web", "auth", "mcp", "oauth"].includes(group)
    ? migration.product
    : "none";
  return {
    route_contract_version: 1,
    route_namespace: group,
    expected_route_id: expected,
    product,
  };
}

export function matchedRoute(template: string, status: number, html: boolean) {
  const route = exactRoutes.get(template) ?? proxyRoutes.get(template);
  if (route) return { route_id: route, route_template: template, route_matched: true };
  if (template === `${MOTION_RELEASES_PATH}*`)
    return { route_id: "motion.release_asset", route_template: template, route_matched: true };
  if ((template === "*" || template === "/*") && status !== 404)
    return {
      route_id: html ? "shell.document" : "shell.asset",
      route_template: "/*",
      route_matched: true,
    };
  return { route_id: "unmatched", route_template: null, route_matched: false };
}
