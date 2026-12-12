import { GAME_PRODUCT, isGameAuthPath } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT, appReleasePath } from "../../../registry/motion-delivery.ts";
import type { routeIntent } from "./request-routes.ts";
import { DESIGN_PRODUCT } from "./design-test.ts";

function productName(product: string) {
  switch (product) {
    case GAME_PRODUCT:
    case MOTION_PRODUCT:
    case DESIGN_PRODUCT:
      return product;
    default:
      return "other";
  }
}

export function proxyBackend(product: string) {
  return product === "amr" ? "amr" : productName(product);
}

function releaseProduct(path: string) {
  if (path.startsWith(appReleasePath(DESIGN_PRODUCT))) return DESIGN_PRODUCT;
  if (path.startsWith(appReleasePath(GAME_PRODUCT))) return GAME_PRODUCT;
}

export function requestSurface(path: string, namespace: string, product: string) {
  const release = releaseProduct(path);
  if (release) return release;
  if (isGameAuthPath(path)) return GAME_PRODUCT;
  const studio = /^\/(?:motion\/|game\/app\/)?studios\/(game|motion|design)(?:\/|$)/iu.exec(path);
  if (studio) return productName(studio[1]?.toLowerCase() ?? "");
  if (/^\/(?:motion\/)?design(?:\/|$)/iu.test(path)) return DESIGN_PRODUCT;
  if (/^\/game(?:\/|$)/iu.test(path)) return GAME_PRODUCT;
  if (namespace === "product_api" && path.startsWith("/api/"))
    return productName(path.split("/", 3)[2] ?? "");
  if ((namespace === "shell" || namespace === "assets") && product === "none") return "shell";
  if (namespace === "mcp" || namespace === "oauth") return "other";
  return productName(product);
}

export function routeGroup(
  route: string,
  intent: ReturnType<typeof routeIntent>,
  stream: boolean,
  path: string,
) {
  const namespace = intent.route_namespace;
  if (route === "preview.frontend" || namespace === "preview") return "preview";
  if (namespace === "mcp") return "mcp";
  if (stream) return "stream";
  if (route === "shell.document") return "document";
  if (
    route === "shell.asset" ||
    route === "motion.release_asset" ||
    namespace === "assets" ||
    releaseProduct(path)
  )
    return "asset";
  if (intent.expected_route_id === "shell.document") return "document";
  if (namespace === "auth" || namespace === "oauth") return "auth";
  if (namespace === "product_api" || namespace === "motion_api") return "api";
  if (namespace === "motion_web" || namespace === "product_web") return "document";
  return "other";
}
