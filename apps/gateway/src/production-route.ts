import { designShell } from "../../../registry/design-delivery.ts";
import { designPaths, isDesignTestPath } from "./design-test.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import type { IncomingMessage } from "node:http";
import { ogsdApi, ogsdBase, ogsdDual } from "../../../registry/ogsd-game.ts";
import {
  productionGameShell,
  productionOrigin,
  productionStudio,
} from "../../../registry/production-site.ts";
import { motionMount } from "../../../registry/shell-mount.ts";
import type { readProductionSite } from "./env.ts";
import { checkedRoute } from "./game-full-site-route.ts";
import { motionServicePath } from "./motion-mount.ts";
import { acceptsHtml } from "./shell.ts";

export type ProductionSite = NonNullable<ReturnType<typeof readProductionSite>>;
const productionMount = {
  ...motionMount,
  production: true as const,
  exitOrigin: productionOrigin,
  gameService: services.service,
};

const testMount = { ...productionMount, exitOrigin: overlay.origin, gameService: overlay.service };

export function siteMount(site: ProductionSite) {
  return site.test ? testMount : productionMount;
}

function owner(path: string, site: ProductionSite) {
  if (path === "/healthz" || path === "/readyz") return "probe";
  if (site.test && site.design && isDesignTestPath(path))
    return path.startsWith(designShell + "/") ? "design-shell" : "design";
  if (site.game) {
    if (path === productionGameShell || path.startsWith(productionGameShell + "/"))
      return "game-shell";
    if (productionStudio(path)) return "game-document";
    if (path === ogsdApi || path.startsWith(ogsdApi + "/")) return "game-api";
    if (site.motion && (path === ogsdDual || path.startsWith(ogsdDual + "/")))
      return path.startsWith(ogsdDual + ogsdApi + "/") ? "game-paired" : "missing";
  }
  if (site.motion) {
    if (motionServicePath(path, productionMount)) return "service";
    if (
      path === motionMount.shellAssetPrefix ||
      path.startsWith(motionMount.shellAssetPrefix + "/")
    )
      return "shell";
    if (path === motionMount.mountBase || path.startsWith(motionMount.mountBase + "/"))
      return "mount";
  }
  return "upstream";
}

export function productionRoute(request: IncomingMessage, site: ProductionSite, upgrade: boolean) {
  const bases = [
    "/healthz",
    "/readyz",
    ...(site.motion ? [motionMount.mountBase] : []),
    ...(site.game ? [ogsdApi, ogsdBase] : []),
  ];
  const route = checkedRoute(
    request.url ?? "",
    bases,
    (path) => owner(path, site),
    site.test && site.design ? designPaths : [],
  );
  if (route === "probe" || route === "invalid" || route === "too-long") return route;
  if (
    request.headers.host !== new URL(siteMount(site).exitOrigin).host ||
    request.headersDistinct.host?.length !== 1
  )
    return "invalid";
  if (
    route === "game-document" &&
    (upgrade || request.method !== "GET" || !acceptsHtml(request.headers.accept))
  )
    return "upstream";
  return route;
}
