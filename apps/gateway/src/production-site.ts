import { AsyncLocalStorage } from "node:async_hooks";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { GAME_PRODUCT } from "../../../registry/game-routing.ts";
import { appReleasePath, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { productionGameShell, productionOrigin } from "../../../registry/production-site.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import { createGateway, type GatewayOptions } from "./app.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { productionIp } from "./game-full-site.ts";
import { productionMount, productionRoute, type ProductionSite } from "./production-route.ts";

const origin = new URL(productionOrigin);

function productGateway(options: GatewayOptions, game: boolean, paired = false) {
  const name = game ? GAME_PRODUCT : MOTION_PRODUCT;
  const registry = options.registry;
  const products = registry.products.filter((item) => item.name === name);
  if (
    !options.productionKeys ||
    products.length !== 1 ||
    products[0]?.serviceUrl !== (game ? services.service : services.motion) ||
    (game ? !registry.appDelivery?.includes(name) : !registry.motionDelivery)
  )
    return;
  try {
    const isolated = { ...registry, products };
    const input = { ...options, registry: isolated };
    if (game) {
      delete isolated.motionDelivery;
      delete input.motionPointer;
      input.productionGame = paired ? "paired" : "standalone";
    } else {
      delete isolated.appDelivery;
      delete isolated.gameCatalogueOwner;
      isolated.sharedSessionCookies = { motion: "omm_session" };
      isolated.isolatedSessionCookiePrefixes = { motion: "omm_" };
      input.mount = productionMount;
    }
    return createGateway(input);
  } catch {
    console.error("od-platform gateway: invalid production mount for " + name);
    return;
  }
}

export function productionRequestListener(
  options: GatewayOptions,
  site: ProductionSite,
  overrideGlobalObjects = true,
) {
  if (options.deployment !== "prod" || options.mount) throw new Error("Invalid production site");
  const client = new AsyncLocalStorage<string>();
  const send = options.fetch ?? fetchWithHost;
  const scoped: GatewayOptions = {
    ...options,
    fetch(request, stream) {
      const ip = client.getStore();
      if (!ip) throw new Error("Missing production client");
      const headers = request.headers;
      for (const key of Array.from(headers.keys()))
        if (
          key.startsWith("x-forwarded-") ||
          key.startsWith("cf-") ||
          ["forwarded", "true-client-ip", "x-client-ip"].includes(key)
        )
          headers.delete(key);
      headers.set("host", origin.host);
      headers.set("x-forwarded-host", origin.host);
      headers.set("x-forwarded-proto", "https");
      headers.set("x-forwarded-port", "443");
      headers.set("x-real-ip", ip);
      headers.set("x-forwarded-for", ip);
      return send(request, stream);
    },
  };
  const motion = site.motion && productGateway(scoped, false);
  const game = site.game && productGateway(scoped, true, Boolean(motion));
  const probes = createGateway({
    registry: { products: [] },
    deployment: "prod",
    ...(options.isDraining && { isDraining: options.isDraining }),
    ...(options.releaseId && { releaseId: options.releaseId }),
  });
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.all("*", (c) => {
    const incoming = c.env.incoming;
    const route = productionRoute(incoming, site, false);
    if (route === "probe") return probes.fetch(c.req.raw, c.env);
    if (options.isDraining?.()) return c.body(null, 503, { Connection: "close" });
    const ip = productionIp(incoming, site.trusted);
    if (!ip) return c.body(null, 400);
    if (route === "upstream" || route === "invalid" || route === "too-long") return c.notFound();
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
