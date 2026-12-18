import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { productApiPrefix } from "@opendesignai/contracts";
import { expect, test } from "vitest";
import { createDevGatewayMiddleware } from "./gateway.ts";

async function serve(listener: RequestListener) {
  const server = createServer(listener).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}

test("the local gateway forwards configured routes and preserves cookie scope", async () => {
  await using upstream = await serve((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Set-Cookie", ["alpha_session=fixture; Path=/", "detail=fixture; Path=/"]);
    req.setEncoding("utf8");
    req.once("data", (body) => res.end(JSON.stringify({ url: req.url, body })));
  });
  const middleware = createDevGatewayMiddleware({
    product: "alpha",
    serviceUrl: `${upstream.origin}/backend`,
    services: { product: "/acme-api" },
    sharedSessionCookies: { alpha: "alpha_session" },
  });
  await using local = await serve((req, res) =>
    middleware(req, res, () => res.writeHead(418).end()),
  );
  const api = productApiPrefix("alpha");
  for (const path of [
    `${api}/echo`,
    "/acme-api",
    "/auth/login",
    "/mcp",
    "/oauth/token",
    "/.well-known/oauth-protected-resource",
    "/connect/app",
    "/mcp-ui/app",
    "/install.md",
  ]) {
    const result = await fetch(`${local.origin}${path}?x=1`, { method: "POST", body: "hello" });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ url: `/backend${path}?x=1`, body: "hello" });
    expect(result.headers.getSetCookie()).toContain("alpha_session=fixture; Path=/");
  }
  const scoped = await fetch(`${local.origin}${api}/echo`, { method: "POST", body: "hello" });
  expect(scoped.headers.getSetCookie()).toContain(`detail=fixture; Path=${api}`);
  await scoped.body?.cancel();
  const adjacent = await fetch(`${local.origin}/acme-api-v2`);
  expect(adjacent.status).toBe(418);
});

test("a local product stays enabled when no upstream is configured", async () => {
  const middleware = createDevGatewayMiddleware({
    product: "alpha",
    features: { preview: true },
    services: { product: "/acme-api" },
    home: "/alpha/demo",
    defaultLocale: "en",
  });
  await using server = await serve((req, res) =>
    middleware(req, res, () => res.writeHead(418).end()),
  );
  const registry = await fetch(`${server.origin}/__od/registry`);
  expect(await registry.json()).toEqual({
    products: [{ name: "alpha", features: { preview: true } }],
    home: "/alpha/demo",
    defaultLocale: "en",
  });
  const disabled = await fetch(`${server.origin}/acme-api/demo`);
  expect(disabled.status).toBe(404);
  expect(await disabled.json()).toEqual({ error: "product_disabled", product: "alpha" });
  for (const path of ["/healthz", "/readyz", "/__od/campaigns"]) {
    const response = await fetch(`${server.origin}${path}`);
    expect(response.status).toBe(200);
    await response.body?.cancel();
  }
});

test.each([
  [{ serviceUrl: "/backend" }, /products\[0\]\.serviceUrl must be an http: or https: URL/],
  [{ features: { "invalid key": true } }, /products\[0\]\.features: key "invalid key"/],
])("rejects invalid gateway options without a product: %j", (options, problem) => {
  expect(() => createDevGatewayMiddleware(options)).toThrow(problem);
});

test("valid gateway options without a product leave the registry empty", async () => {
  const middleware = createDevGatewayMiddleware({
    serviceUrl: "http://127.0.0.1:4173",
    features: { preview: true },
  });
  await using server = await serve((req, res) =>
    middleware(req, res, () => res.writeHead(418).end()),
  );
  const registry = await fetch(`${server.origin}/__od/registry`);
  expect(await registry.json()).toEqual({ products: [] });
});

test("the local Design gateway forwards an explicit sidebar preset", async () => {
  const sidebar = { frames: ["design"], items: { designStudio: "/design" } };
  const middleware = createDevGatewayMiddleware({ product: "design", sidebar });
  await using server = await serve((req, res) =>
    middleware(req, res, () => res.writeHead(418).end()),
  );
  const response = await fetch(server.origin + "/__od/registry");
  expect(await response.json()).toMatchObject({ sidebar });
});
