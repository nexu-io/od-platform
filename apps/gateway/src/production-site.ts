import studioMenu from "../../../registry/studio-sidebar.json" with { type: "json" };
import { accountRollout } from "./account-rollout.ts";
import { studioSidebar } from "../../../registry/studio-sidebar.ts";
import { studioHandler } from "./studio-site.ts";
import { studioMotion } from "../../../registry/studio.ts";
import { clientScope } from "./client-scope.ts";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { appReleasePath, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { productionGameShell } from "../../../registry/production-site.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import { createGateway, type GatewayOptions } from "./app.ts";
import { productionIp } from "./game-full-site.ts";
import { siteMount, productionRoute, type ProductionSite } from "./production-route.ts";
import { testServices } from "./rehearsal.ts";
import { matchesSiteRegistry, matchesRehearsalRegistry } from "./ogsd.ts";

function checkTestSite(options: GatewayOptions, site: ProductionSite) {
  const target = testServices(site.testTarget);
  if (
    options.deployment !== "test" ||
    options.testTarget ||
    options.studioOrigin ||
    options.productionKeys ||
    options.appStore ||
    options.motionStore ||
    options.mount ||
    options.gameSigning ||
    options.prPreview ||
    options.prFrontendPreview ||
    options.localRouting ||
    (site.studioPassthrough
      ? options.registry.products.length ||
        options.registry.appDelivery ||
        options.registry.motionDelivery ||
        options.registry.gameTestPartition ||
        options.registry.motionTestPartition ||
        options.motionPointer ||
        options.appArchive ||
        options.appPointers?.size
      : !options.shellDir ||
        !options.appArchive ||
        !options.appPointers?.has(GAME_PRODUCT) ||
        options.shellHeaders?.gameModelOrigin ||
        options.shellHeaders?.gameStorageOrigin !== target.storage ||
        options.shellHeaders.preconnectOrigins.length !== 1 ||
        options.shellHeaders.preconnectOrigins[0] !== target.motionPreview ||
        !(options.motionPointer
          ? matchesRehearsalRegistry(options.registry, site.testTarget)
          : !site.testTarget && matchesSiteRegistry(options.registry, target)))
  )
    throw new Error("Invalid Test site dependencies");
}

function productGateway(
  options: GatewayOptions,
  site: ProductionSite,
  game: boolean,
  paired = false,
) {
  const name = game ? GAME_PRODUCT : MOTION_PRODUCT;
  const registry = options.registry;
  const products = registry.products.filter((item) => item.name === name);
  if (
    !site.test &&
    (!options.productionKeys ||
      products.length !== 1 ||
      products[0]?.serviceUrl !== (game ? services.service : services.motion) ||
      (game ? !registry.appDelivery?.includes(name) : !registry.motionDelivery))
  )
    return;
  try {
    const isolated = { ...registry, products };
    if (site.test) delete isolated.gameTestPartition;
    const input = { ...options, registry: isolated };
    if (site.accountRollout) {
      const host = new URL(siteMount(site).exitOrigin).host;
      const service = products[0]?.serviceUrl;
      if (!options.fetch || !service) throw new Error("Missing account rollout service");
      input.accountRollout = accountRollout(options.fetch, service, host, !game);
    }
    if (game) {
      delete isolated.motionDelivery;
      if (site.test) delete isolated.motionTestPartition;
      delete input.motionPointer;
      input.productionGame = paired ? "paired" : "standalone";
    } else {
      if (options.studioOrigin) {
        isolated.sidebar = studioSidebar(site);
        isolated.links = { ...studioMenu.links, ...isolated.links };
      }
      delete isolated.appDelivery;
      delete isolated.gameCatalogueOwner;
      isolated.sharedSessionCookies = { motion: "omm_session" };
      isolated.isolatedSessionCookiePrefixes = { motion: "omm_" };
      input.mount = options.studioOrigin
        ? {
            ...siteMount(site),
            studio: true,
            motionMediaOrigins: [
              (site.test ? testServices(site.testTarget) : services).motionStorage,
            ],
            exitOrigin: options.studioOrigin,
            servicePrefix: studioMotion.servicePrefix,
          }
        : siteMount(site);
    }
    return createGateway(input);
  } catch (error) {
    if (site.test) throw error;
    console.error("od-platform gateway: invalid production mount for " + name);
    return;
  }
}

export function productionRequestListener(
  options: GatewayOptions,
  site: ProductionSite,
  overrideGlobalObjects = true,
) {
  if (site.test) {
    checkTestSite(options, site);
    if (site.testTarget) options = { ...options, testTarget: site.testTarget };
  } else if (
    options.mount ||
    options.studioOrigin ||
    options.testTarget ||
    site.testTarget ||
    options.deployment !== "prod"
  )
    throw new Error("Invalid production site");
  const origin = new URL(siteMount(site).exitOrigin);
  const { client, scoped } = clientScope(options, origin);
  const motion = site.motion && productGateway(scoped, site, false);
  const game = site.game && productGateway(scoped, site, true, Boolean(motion));
  const probes = createGateway({
    registry: { products: [] },
    deployment: site.test ? "test" : "prod",
    ...(options.isShuttingDown && { isShuttingDown: options.isShuttingDown }),
    ...(options.isDraining && { isDraining: options.isDraining }),
    ...(options.releaseId && { releaseId: options.releaseId }),
  });
  const studio =
    !site.studioPassthrough &&
    site.studio &&
    studioHandler(options, site, site.studio, (input, isGame) =>
      productGateway(input, site, isGame),
    );
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.all("*", (c) => {
    const incoming = c.env.incoming;
    const route = productionRoute(incoming, site, false);
    if (route === "probe") return probes.fetch(c.req.raw, c.env);
    if (studio && incoming.headers.host === site.studio?.host) return studio(c);
    if (options.isDraining?.()) return c.body(null, 503, { Connection: "close" });
    const ip = productionIp(incoming, site.trusted);
    if (!ip) return c.body(null, 400);
    if (route === "upstream" || route === "invalid" || route === "too-long") return c.notFound();
    if (route === "missing" || (route === "game-paired" && (!motion || !game))) return c.notFound();
    const handler = route.startsWith("game-") ? game : motion;
    if (!handler) return c.body(null, 503, { "Cache-Control": "no-store" });
    const url = new URL(c.req.url);
    if (url.pathname !== incoming.url?.split("?", 1)[0]) return c.body(null, 400);
    let request = c.req.raw;
    if (route === "game-shell") {
      const local = url.pathname.slice(productionGameShell.length);
      if (
        local !== "/__od/registry" &&
        !local.startsWith("/assets/") &&
        !local.startsWith(appReleasePath(GAME_PRODUCT))
      )
        return c.notFound();
      url.pathname = local;
      request = new Request(url, request);
    }
    return client.run(ip, async () => {
      const response = await handler.fetch(request, c.env);
      if (route === "game-document") response.headers.append("Vary", "Accept");
      return response;
    });
  });
  return getRequestListener(app.fetch, { overrideGlobalObjects });
}
