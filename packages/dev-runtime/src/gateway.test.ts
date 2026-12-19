import { verify } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { motionApiPrefix } from "../../../apps/gateway/src/app.ts";
import { once } from "node:events";
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import { productApiPrefix } from "@opendesignai/contracts";
import { expect, test, vi } from "vitest";
import {
  createDevGatewayMiddleware,
  createLocalDesignKey,
  startLocalMotionSession,
} from "./index.ts";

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

const designOptions = {
  product: "design",
  serviceUrl: "http://127.0.0.1:8401",
  features: { platformSession: true },
  services: { product: motionApiPrefix, auth: "/auth" },
  sharedSessionCookies: { motion: "om_session" },
  home: "/design",
};

test("routes Motion separately and signs only the mounted Design request with the local key", async () => {
  using key = createLocalDesignKey();
  let middleware: ReturnType<typeof createDevGatewayMiddleware>;
  await using local = await serve((req, res) =>
    middleware(req, res, () => res.writeHead(418).end()),
  );
  const { origin } = local;
  await using motion = await startLocalMotionSession({
    origin,
    appUserId: "alice",
    workspaceId: "team",
  });
  const forwarded: IncomingMessage[] = [];
  await using cloud = await serve((req, res) => {
    forwarded.push(req);
    res.writeHead(200).end();
  });
  vi.stubEnv("OD_DESIGN_SIGNING_SITE", "fixed-test");
  vi.stubEnv("OD_DESIGN_SIGNING_KEY_PATH", "unused");
  try {
    middleware = createDevGatewayMiddleware({
      ...designOptions,
      serviceUrl: cloud.origin,
      localDesign: { origin, motionUrl: motion.motionUrl, signing: key.signing },
    });
  } finally {
    vi.unstubAllEnvs();
  }
  const headers = { cookie: motion.cookie };
  expect(await (await fetch(origin + "/__od/registry")).json()).toMatchObject({
    products: [{ name: "design", features: designOptions.features }, { name: "motion" }],
    services: designOptions.services,
    sidebar: {
      frames: ["design", "motion"],
      items: { designStudio: "/design", motionStudio: "/motion" },
    },
  });
  for (const route of ["/auth/me", motionApiPrefix + "/account/summary?refresh=true"]) {
    const response = await fetch(origin + route, { headers });
    expect(await response.json()).toMatchObject({
      user: { appUserId: "alice" },
      activeWorkspace: { externalWorkspaceId: "team" },
    });
    expect((await fetch(origin + route)).status).toBe(401);
    expect((await fetch(origin + route, { headers, method: "POST" })).status).toBe(404);
  }
  const target = "/auth/session";
  const url = origin + productApiPrefix("design") + target;
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url, { headers: { cookie: "om_session=unrelated" } })).status).toBe(401);
  expect((await fetch(url, { headers: { ...headers, origin: cloud.origin } })).status).toBe(403);
  expect((await fetch(url, { headers })).status).toBe(200);
  expect(forwarded).toHaveLength(1);
  const request = forwarded[0]!;
  expect(request.url).toBe(target);
  expect(request.headers.cookie).toBeUndefined();
  const [header, payload, signature] = String(request.headers["x-od-design-assertion"]).split(".");
  expect(
    verify(
      null,
      Buffer.from(header + "." + payload),
      key.verificationKey.spki,
      Buffer.from(signature!, "base64url"),
    ),
  ).toBe(true);
  expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toMatchObject({
    iss: "od-platform:local:design",
    aud: "open-design:local:cloud-api",
    sub: "alice",
    wid: "team",
    target,
  });
});

test("checks the local binding, mounted service, key and active signing window before serving", () => {
  using key = createLocalDesignKey();
  const { signing } = key;
  expect(statSync(signing.path).mode & 0o777).toBe(0o600);
  const localDesign = {
    origin: "http://127.0.0.1:5173",
    motionUrl: "http://127.0.0.1:8402",
    signing,
  };
  const options = { ...designOptions, localDesign };
  for (const change of [
    { product: "game" },
    { features: {} },
    { services: {} },
    { sharedSessionCookies: {} },
    { serviceUrl: "https://remote.invalid" },
  ])
    expect(() => createDevGatewayMiddleware({ ...options, ...change })).toThrow(/Set /);
  for (const change of [
    { origin: localDesign.origin + "/" },
    { origin: "http://0.0.0.0:5173" },
    { motionUrl: "http://localhost.evil:1234" },
    { motionUrl: designOptions.serviceUrl },
  ])
    expect(() =>
      createDevGatewayMiddleware({ ...options, localDesign: { ...localDesign, ...change } }),
    ).toThrow(/loopback/);
  const now = Math.floor(Date.now() / 1000);
  for (const window of [
    { start: String(now + 30) },
    { end: String(now + 10) },
    { start: "1", end: "2" },
  ])
    expect(() =>
      createDevGatewayMiddleware({
        ...options,
        localDesign: { ...localDesign, signing: { ...signing, ...window } },
      }),
    ).toThrow(/30 seconds/);
  key.dispose();
  expect(existsSync(signing.path)).toBe(false);
  expect(() => createDevGatewayMiddleware(options)).toThrow(/createLocalDesignKey/);
});

const custom = { frames: ["design"], items: { designStudio: "/design" } };
const defaults = expect.objectContaining({
  frames: ["design", "motion"],
  appsLinks: true,
  tasks: true,
});
test.each([
  ["design", undefined, defaults],
  ["motion", undefined, defaults],
  ["game", undefined, undefined],
  ["design", false, undefined],
  ["motion", false, undefined],
  ["design", custom, custom],
] as const)(
  "serves the expected sidebar for local %s with option %j",
  async (product, sidebar, expected) => {
    const middleware = createDevGatewayMiddleware({
      product,
      ...(sidebar !== undefined && { sidebar }),
    });
    await using server = await serve((req, res) =>
      middleware(req, res, () => res.writeHead(418).end()),
    );
    const response = await fetch(server.origin + "/__od/registry");
    expect(await response.json()).toEqual({ products: [{ name: product }], sidebar: expected });
  },
);

test("local studios share the disposable account and keep private project reads behind it", async () => {
  using key = createLocalDesignKey();
  let middleware: ReturnType<typeof createDevGatewayMiddleware>;
  await using local = await serve((req, res) =>
    middleware(req, res, () => res.writeHead(418).end()),
  );
  const { origin } = local;
  await using motion = await startLocalMotionSession({
    origin,
    studios: true,
    appUserId: "alice",
    workspaceId: "team",
  });
  middleware = createDevGatewayMiddleware({
    ...designOptions,
    localDesign: {
      origin,
      motionUrl: motion.motionUrl,
      signing: key.signing,
      studioShell: "shell",
    },
  });
  const registry = await (await fetch(origin + "/__od/registry")).json();
  expect(registry).toMatchObject({
    sidebar: defaults,
    products: [
      { name: "design", features: designOptions.features },
      { name: "motion", features: { diskless: true } },
      { name: "game" },
    ],
  });
  expect(JSON.stringify(registry)).not.toContain(motion.motionUrl);
  const game = origin + productApiPrefix("game");
  const service = origin + motionApiPrefix;
  const headers = { cookie: motion.cookie };
  expect(await (await fetch(game + "/games")).json()).toMatchObject({
    games: [],
    counts: {},
    nextOffset: null,
  });
  expect(await (await fetch(service + "/template-catalog")).json()).toMatchObject({
    catalogReady: true,
    total: 1,
  });
  const projects = service + "/projects";
  for (const resource of [projects, game + "/super-agent/chats"]) {
    expect((await fetch(resource)).status).toBe(401);
    expect((await fetch(resource, { headers: { cookie: "om_session=other" } })).status).toBe(401);
    expect((await fetch(resource, { headers })).status).toBe(200);
    expect((await fetch(resource, { headers, method: "POST" })).status).toBe(404);
  }
  const catalog = (await (await fetch(projects, { headers })).json()) as { activeId: string };
  const preview = service + "/preview/open?projectId=";
  const open = { headers, method: "POST" };
  expect((await fetch(preview + "missing", open)).status).toBe(404);
  const result = await fetch(preview + catalog.activeId, open);
  expect(await result.json()).toMatchObject({ artifact: { projectId: catalog.activeId } });
  const html = origin + productApiPrefix("projects") + "/" + catalog.activeId + "/preview";
  expect((await fetch(html)).status).toBe(401);
  expect(await (await fetch(html, { headers })).text()).toContain("data-composition-id");
});
