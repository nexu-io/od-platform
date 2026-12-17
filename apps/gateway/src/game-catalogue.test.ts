import { expect, it, vi } from "vitest";
import { createGateway } from "./app.ts";
import { parseRegistry, publishRegistry } from "./registry.ts";
import { gatewayRouteContract, matchedRoute, routeIntent } from "./request-routes.ts";
import { requestSurface } from "./http-dimensions.ts";

const motion = { name: "motion", serviceUrl: "https://motion.example" };
const game = { name: "game", serviceUrl: "https://game.example/base" };
const products = [motion, game];
const approved = {
  products,
  gameCatalogueOwner: "game",
  isolatedSessionCookiePrefixes: { game: "game_" },
  sharedSessionCookies: { motion: "om_session" },
};
const registry = parseRegistry(JSON.stringify(approved));
const catalogue = "/cloud-api/games";

it.each([
  [catalogue, 200, null],
  [catalogue + "/external-feed", 403, "game_session=restricted"],
  [catalogue + "/catch-goose-3d/preview-url", 401, "game_session=stale"],
  [catalogue, 503, null],
] as const)("forwards %s exactly once and preserves status %i", async (path, status, session) => {
  const fetch = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) =>
    Response.json(
      { method: request.method, url: request.url, cookie: request.headers.get("cookie") },
      { status },
    ),
  );
  const gateway = createGateway({ registry, fetch });
  const target = path + "?tag=a&tag=b&next=%2F";
  const cookie = ["om_session=other", "preference=other", session].filter(Boolean).join("; ");
  const result = await gateway.request(target, { headers: { cookie } });
  expect(result.status).toBe(status);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await result.json()).toEqual({
    method: "GET",
    url: game.serviceUrl + target,
    cookie: session,
  });
  expect(result.headers.get("cache-control")).toContain("no-store");
});

it("rejects other methods, ambiguous paths and unrelated cloud endpoints", async () => {
  const fetch = vi.fn<(request: Request) => Promise<Response>>(
    async (request: Request) => new Response(request.url),
  );
  const gateway = createGateway({ registry, fetch });
  for (const method of ["POST", "HEAD", "PUT", "DELETE", "OPTIONS"]) {
    expect((await gateway.request(catalogue, { method })).status).toBe(404);
  }
  for (const path of [
    "play",
    "/",
    "/external-feed/extra",
    "/a/b/preview-url",
    "/a%2Fb/preview-url",
    "/a%5Cb/preview-url",
    "//preview-url",
    "/a/play",
    "/billing",
    "/callback",
  ]) {
    expect((await gateway.request(catalogue + path)).status).toBe(404);
  }
  expect((await gateway.request("/cloud-api/account/summary")).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
  await gateway.request("/api/games/catalog");
  await gateway.request("/motion-api/games/catalog");
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [request] of fetch.mock.calls)
    expect(new URL(request.url).origin).toBe(motion.serviceUrl);
});

it("requires a private ownership declaration and a real Game service", async () => {
  expect(publishRegistry(registry)).not.toHaveProperty("gameCatalogueOwner");
  for (const invalid of [
    { ...approved, products: [motion] },
    { ...approved, gameCatalogueOwner: "motion" },
  ]) {
    expect(() => parseRegistry(JSON.stringify(invalid))).toThrow(/gameCatalogueOwner/u);
  }
  for (const config of [
    { products: [motion] },
    { products },
    { products: [motion], links: { gameTestFixture: "/game/app" } },
  ]) {
    const fetch = vi.fn<(request: Request) => Promise<Response>>(async () => new Response());
    const gateway = createGateway({
      registry: config,
      deployment: "test",
      shellDir: "unused",
      fetch,
    });
    for (const path of [catalogue, catalogue + "/external-feed"])
      for (const method of ["GET", "HEAD"])
        expect((await gateway.request(path, { method })).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  }
});

it("classifies only opted-in catalogue reads as Game API traffic", () => {
  const services = new Map([[game.name, game.serviceUrl]]);
  const enabled = gatewayRouteContract(services, false, { registry });
  const intent = routeIntent(catalogue, "GET", false, catalogue, enabled);
  expect(intent).toMatchObject({
    product: "game",
    route_namespace: "product_api",
    expected_route_id: "proxy.game_catalogue",
  });
  expect(requestSurface(catalogue, intent.route_namespace, intent.product)).toBe("game");
  expect(matchedRoute("/cloud-api/games/*").route_id).toBe(intent.expected_route_id);
  expect(routeIntent(catalogue, "HEAD", false, catalogue, enabled).expected_route_id).toBeNull();
  expect(
    routeIntent(catalogue, "GET", false, catalogue, gatewayRouteContract(services))
      .expected_route_id,
  ).toBeNull();
});

it("forwards only the declared shared session and prevents catalogue cookie writes", async () => {
  const gateway = createGateway({
    registry: {
      products,
      gameCatalogueOwner: "game",
      sharedSessionCookies: { game: "og_session" },
    },
    fetch: async (request) =>
      Response.json(request.headers.get("cookie"), {
        headers: { "Set-Cookie": "og_session=updated; Path=/" },
      }),
  });
  const result = await gateway.request(catalogue, {
    headers: { cookie: "other=unrelated; og_session=approved" },
  });
  expect(await result.json()).toBe("og_session=approved");
  expect(result.headers.has("set-cookie")).toBe(false);
});

it.each([true, false])(
  "keeps catalogue errors JSON on document navigation when draining is %s",
  async (draining) => {
    const gateway = createGateway({
      registry,
      shellDir: "unused",
      isDraining: () => draining,
      fetch: async () => {
        throw new Error("unavailable");
      },
    });
    const result = await gateway.request(catalogue, {
      headers: { Accept: "text/html", "Sec-Fetch-Dest": "document" },
    });
    expect(result.status).toBe(draining ? 503 : 502);
    expect(result.headers.get("content-type")).toContain("application/json");
    expect(await result.json()).toMatchObject({
      error: draining ? "gateway_draining" : "upstream_unavailable",
    });
  },
);

it("applies the approved host API policy and sends no cookies without a Game session binding", async () => {
  const gateway = createGateway({
    registry: { products, gameCatalogueOwner: "game" },
    responseHeaderHosts: new Set(["shell.example"]),
    fetch: async (request) => Response.json({ cookie: request.headers.get("cookie") }),
  });
  const response = await gateway.request("https://shell.example" + catalogue, {
    headers: { cookie: "unrelated=private" },
  });
  expect(await response.json()).toEqual({ cookie: null });
  expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  expect(response.headers.get("Content-Security-Policy-Report-Only")).toContain(
    "default-src 'none'",
  );
});
