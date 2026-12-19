import { studioRoot, studioAssets, within } from "../../../registry/studio.ts";
import { testServices } from "./rehearsal.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import type { IncomingMessage } from "node:http";
import { gameStudioPath, ogsdApi, ogsdBase, ogsdDual } from "../../../registry/ogsd-game.ts";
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

export function siteMount(site: ProductionSite) {
  if (!site.test)
    return {
      ...productionMount,
      ...(site.motionMediaOrigins && { motionMediaOrigins: site.motionMediaOrigins }),
    };
  const target = testServices(site.testTarget);
  return {
    ...productionMount,
    exitOrigin: target.origin,
    gameService: target.service,
    motionMediaOrigins: [target.motionStorage],
  };
}

function owner(path: string, site: ProductionSite, forwarded: boolean) {
  if (
    forwarded &&
    (path === "/healthz" || (site.motion && path === motionMount.shellAssetPrefix + "/healthz"))
  )
    return "game-original";
  if (path === "/healthz" || path === "/readyz") return "probe";
  if (site.game) {
    if (path === productionGameShell || path.startsWith(productionGameShell + "/"))
      return "game-shell";
    if (productionStudio(path)) return gameStudioPath(path) ? "game-document" : "game-original";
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
  if (site.studioPassthrough) {
    const raw = request.url ?? "";
    if (
      !upgrade &&
      (raw === "/healthz" || raw === "/readyz") &&
      !request.headers["x-forwarded-for"]
    )
      return "probe";
    const bases = [studioRoot, studioAssets];
    const path = raw.split("?", 1)[0] ?? "";
    if (!bases.some((base) => within(path, base))) return "invalid";
    return checkedRoute(raw, bases, () => "upstream");
  }
  const bases = [
    "/healthz",
    "/readyz",
    ...(site.motion ? [motionMount.mountBase] : []),
    ...(site.game ? [ogsdApi, ogsdBase] : []),
  ];
  const forwarded = site.forward && !upgrade && Boolean(request.headers["x-forwarded-for"]);
  const route = checkedRoute(request.url ?? "", bases, (path) => owner(path, site, forwarded));
  if (route === "probe" || route === "invalid" || route === "too-long") return route;
  if (
    request.headers.host !== new URL(siteMount(site).exitOrigin).host ||
    request.headersDistinct.host?.length !== 1
  )
    return "invalid";
  if (
    route === "game-original" ||
    (route === "game-document" &&
      (upgrade || request.method !== "GET" || !acceptsHtml(request.headers.accept)))
  )
    return "upstream";
  return route;
}
