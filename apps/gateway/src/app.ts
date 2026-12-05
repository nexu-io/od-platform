import { enabledProducts } from "@opendesignai/contracts";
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
 * `/api/<product>/*` goes to that product's service, path and query unchanged, below the
 * service URL's own path if it has one. A redirect from the service reaches the browser as is.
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
    return proxy(serviceTarget(serviceUrl, new URL(c.req.url)), {
      raw: c.req.raw,
      // A redirect is the browser's to follow: the gateway passes the 3xx on as it came.
      redirect: "manual",
      ...(options.fetch ? { customFetch: options.fetch } : {}),
    });
  });

  return app;
}

/**
 * Where a request goes: the service URL with the request's path appended to the service's own
 * path (`http://svc/base` + `/api/motion/x` → `http://svc/base/api/motion/x`), and the request's
 * query. The registry refuses a service URL with a query or fragment (`validateRegistry`).
 */
function serviceTarget(serviceUrl: string, incoming: URL): URL {
  const target = new URL(serviceUrl);
  target.pathname = `${target.pathname.replace(/\/+$/, "")}${incoming.pathname}`;
  target.search = incoming.search;
  return target;
}
