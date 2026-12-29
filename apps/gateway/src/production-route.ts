import fixedTestSite from "../../../registry/fixed-test-site.json" with { type: "json" };
import { overlay } from "../../../registry/game-test-overlay.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import type { IncomingMessage } from "node:http";
import { gameStudioPath, ogsdApi, ogsdBase, ogsdDual } from "../../../registry/ogsd-game.ts";
import {
  productionGameShell,
  productionOrigin,
  productionStudio,
} from "../../../registry/production-site.ts";
import { motionMount } from "../../../registry/shell-mount.ts";
import { studioGateway, type readProductionSite } from "./env.ts";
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

const testMount = {
  ...productionMount,
  gameService: overlay.service,
  motionMediaOrigins: [overlay.motionStorage],
};

export function siteMount(site: ProductionSite) {
  if (site.studio)
    return {
      ...productionMount,
      exitOrigin: site.studio.origin,
      gameService: site.studio.gameService,
    };
  if (site.test) {
    const exitOrigin = site.testOrigin ?? overlay.origin;
    const fixedGame =
      exitOrigin === "https://" + fixedTestSite.host ||
      (exitOrigin === overlay.origin &&
        (site.upstreams?.design?.hostname === fixedTestSite.designHost ||
          site.upstreams?.opentv?.hostname === fixedTestSite.opentvHost));
    return {
      ...testMount,
      exitOrigin,
      ...(fixedGame && { gameService: fixedTestSite.gameService }),
    };
  }
  return {
    ...productionMount,
    ...(site.motionMediaOrigins && { motionMediaOrigins: site.motionMediaOrigins }),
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

export function passthroughOnly(site: ProductionSite) {
  return site.forward && !site.motion && !site.game;
}

export function productionRoute(request: IncomingMessage, site: ProductionSite, upgrade: boolean) {
  if (studioGateway) return site.studio?.route(request, upgrade) ?? "invalid";
  const bases = [
    "/healthz",
    "/readyz",
    ...(site.motion ? [motionMount.mountBase] : []),
    ...(site.game ? [ogsdApi, ogsdBase] : []),
  ];
  const forwarded = site.forward && !upgrade && Boolean(request.headers["x-forwarded-for"]);
  const route = checkedRoute(
    request.url ?? "",
    bases,
    (path) => owner(path, site, forwarded),
    !passthroughOnly(site),
  );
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

export function serviceRoute(target: string, studio: boolean) {
  const prefix = studio ? "/studio" : "";
  const path = target.slice(prefix.length);
  const match = /^\/api\/(design|opentv|internal)(?:[/?]|$)/u.exec(path);
  if (match?.[1] === "internal") return "forbidden";
  const base = prefix + "/api/internal";
  const checked = checkedRoute(
    target,
    [base],
    (raw) => (raw === base || raw.startsWith(base + "/") ? "forbidden" : "upstream"),
    false,
  );
  if (checked !== "upstream") return "forbidden";
  if (match?.[1] === "design" || match?.[1] === "opentv")
    return { product: match[1], path } as const;
}
