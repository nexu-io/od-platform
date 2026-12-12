import { GAME_PRODUCT, isGameAuthPath } from "../../../registry/game-routing.ts";
import { MOTION_PRODUCT, appReleasePath } from "../../../registry/motion-delivery.ts";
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

export function requestSurface(path: string, namespace: string, product: string) {
  if (path.startsWith(appReleasePath(DESIGN_PRODUCT))) return DESIGN_PRODUCT;
  if (path.startsWith(appReleasePath(GAME_PRODUCT)) || isGameAuthPath(path)) return GAME_PRODUCT;
  const studio = /^\/(?:motion\/|game\/app\/)?studios\/(game|motion|design)(?:\/|$)/u.exec(path);
  if (studio) return productName(studio[1] ?? "");
  if (/^\/(?:motion\/)?design(?:\/|$)/u.test(path)) return DESIGN_PRODUCT;
  if (/^\/game(?:\/|$)/u.test(path)) return GAME_PRODUCT;
  if (namespace === "product_api") return productName(path.split("/", 3)[2] ?? "");
  if (namespace === "shell" && product === "none") return "shell";
  if (namespace === "mcp" || namespace === "oauth") return "other";
  return productName(product);
}

export function routeGroup(route: string, namespace: string, stream: boolean) {
  if (route === "preview.frontend" || namespace === "preview") return "preview";
  if (namespace === "mcp") return "mcp";
  if (stream) return "stream";
  if (route === "shell.document") return "document";
  if (route === "shell.asset" || route === "motion.release_asset" || namespace === "assets")
    return "asset";
  if (namespace === "auth" || namespace === "oauth") return "auth";
  if (namespace === "product_api" || namespace === "motion_api") return "api";
  if (namespace === "motion_web" || namespace === "product_web") return "document";
  return "other";
}
