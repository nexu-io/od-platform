import { enabledProducts } from "@open-design/contracts";
import { Hono } from "hono";
import { proxy } from "hono/proxy";
import { publishRegistry, type GatewayRegistry } from "./registry.ts";

export interface GatewayOptions {
  registry: GatewayRegistry;
  /** Injected for tests; defaults to the global fetch. */
  fetch?: (request: Request) => Promise<Response>;
}

/**
 * The single entry point in front of every product service.
 *
 * `/api/<product>/*` goes to that product's service, path and query unchanged.
 * A product without a configured service URL is disabled: its API returns 404
 * and the shell does not show it, because `/__od/registry` omits it.
 */
export function createGateway(options: GatewayOptions): Hono {
  const services = new Map(
    enabledProducts(options.registry).map((product) => [product.name, product.serviceUrl]),
  );
  const app = new Hono();

  app.get("/healthz", (c) => c.json({ ok: true }));

  app.get("/__od/registry", (c) => c.json(publishRegistry(options.registry)));

  app.all("/api/:product/*", async (c) => {
    const product = c.req.param("product");
    const serviceUrl = services.get(product);
    if (!serviceUrl) return c.json({ error: "product_disabled", product }, 404);
    const incoming = new URL(c.req.url);
    const target = new URL(incoming.pathname + incoming.search, serviceUrl);
    return proxy(target, {
      raw: c.req.raw,
      ...(options.fetch ? { customFetch: options.fetch } : {}),
    });
  });

  return app;
}
