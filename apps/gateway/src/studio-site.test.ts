import { afterEach, expect, it, vi } from "vitest";
import { studioOrigin, studioGame, studioMotion } from "../../../registry/studio.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import { productionOrigin } from "../../../registry/production-site.ts";
import { motionReleaseBase } from "../../../registry/motion-delivery.ts";
import { deliveryFixture } from "../../../scripts/lib/production-delivery-fixture.ts";
import { productionFixture, direct, client } from "../../../scripts/lib/production-site-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { readProductionSite } from "./env.ts";

const flags = { forward: true, game: true, motion: true };
const host = "studio-origin.example";
const config = { origin: "https://" + host, proxyChain: direct + ";10.2.0.0/24;10.1.0.0/24" };
const enable = (overrides = {}) =>
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...config, ...overrides }));
function headers(path: string) {
  return {
    host,
    "x-forwarded-host": new URL(studioOrigin).host,
    "x-od-public-origin": "https://forged.example",
    "x-forwarded-proto": "https",
    "x-original-uri": path,
    "x-forwarded-for": client + ", 10.1.0.2, 10.2.0.1",
  };
}
const cookie = "om_session=game; omm_session=motion; unrelated=ignored";
afterEach(() => vi.unstubAllEnvs());

it.each([undefined, "0"])("does not claim the new origin when disabled (%s)", async (value) => {
  vi.stubEnv("OD_STUDIO_SITE", value);
  using fixture = await productionFixture(flags);
  expect(readProductionSite()?.studio).toBeUndefined();
  expect((await fixture.read("/studio/", headers("/studio/"))).status).toBe(400);
  expect((await fixture.read("/studio/")).body).toBe("/studio/");
});

it.each([
  { origin: studioOrigin },
  { origin: productionOrigin },
  { origin: "http://origin.example" },
  { origin: "https://origin.example/x" },
  { proxyChain: "" },
  { proxyChain: "0.0.0.0/0" },
  { callbacks: { game: studioOrigin + "/auth/callback" } },
  { callbacks: { motion: "https://other.example/auth/callback" } },
])("refuses incomplete routing %j", (override) => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", direct);
  vi.stubEnv("OD_PROD_FULL_SITE", "1");
  enable(override);
  expect(readProductionSite).toThrow(/OD_STUDIO_SITE/);
});

it("requires a single origin Host, exact proxy order, original target and same-origin writes", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async (request: Request) => new Response(request.url),
  );
  using fixture = await productionFixture(flags, {
    registry: { products: [] },
    deployment: "prod",
    fetch: send,
  });
  const path = "/studio/?a=1%2B2";
  const valid = headers(path);
  for (const invalid of [
    { host: "open-design.ai" },
    { host: "unknown.example" },
    { "x-forwarded-host": host },
    { "x-forwarded-proto": "http" },
    { "x-forwarded-for": client + ", 10.2.0.1, 10.1.0.2" },
    { "x-forwarded-for": "192.0.2.3," + valid["x-forwarded-for"] },
    { "x-forwarded-for": client },
    { "x-original-uri": "/studio/" },
    { "cf-connecting-ip": "192.0.2.2" },
    { forwarded: "host=open-design.ai" },
    { origin: "https://foreign.example" },
    { connection: "upgrade", upgrade: "websocket" },
  ])
    expect((await fixture.read(path, { ...valid, ...invalid })).status).toBeGreaterThanOrEqual(400);
  const write = studioGame.services.auth + "/logout";
  expect((await fixture.read(write, headers(write), "POST")).status).toBe(403);
  expect(
    (
      await fixture.read(
        write,
        { ...headers(write), origin: studioOrigin, "sec-fetch-site": "cross-site" },
        "POST",
      )
    ).status,
  ).toBe(403);
  expect(send).not.toHaveBeenCalled();
  const home = await fixture.read(path, { ...valid, cookie, "x-real-ip": "forged" });
  expect(home.body).toBe(services.service + "/?a=1%2B2");
  const upstream = send.mock.calls[0]![0].headers;
  expect(upstream.get("x-real-ip")).toBe(client);
  expect(upstream.get("x-forwarded-for")).toBe(client);
  expect(upstream.get("host")).toBe("open-design.ai");
  expect(upstream.get("x-od-public-origin")).toBe(studioOrigin);
  expect(upstream.get("cookie")).toBe("om_session=game");
  expect(upstream.has("x-original-uri")).toBe(false);
  expect((await fixture.read("/")).body).toBe("/");
  fixture.drain();
  expect((await fixture.read(path, valid)).status).toBe(503);
});

it("contains fallback and rejects ambiguous or overlapping paths before forwarding", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async () => new Response("unexpected"),
  );
  using fixture = await productionFixture(flags, {
    registry: { products: [] },
    deployment: "prod",
    fetch: send,
  });
  for (const path of [
    "/",
    "/api/game",
    "/design-system/a.css",
    "/assets/app.js",
    "/motion",
    "/studios/game",
    "/studio-other",
    "/studio-assets/motion/session",
    "/studio-assets/game/assets/",
    "/studio-assets/game/build/auth/me",
    "/studio-assets/game/build/cloud-api/games",
    "/studio-assets/game/build/__od/registry",
    "/studio/_api/site/auth/me",
    "/studio/_api/site/healthz",
    "/studio/cloud-api/games",
    "/studio-assets/game/__od/registry",
    "/studio/_api/unknown",
    "/studio/../api",
    "/studio/game/%252e%252e",
    "/studio/%6dotion",
    "/studio//game",
    "/studio/motion/_shell/session",
    "/studio/motion/_svc/api",
    "/studio/studio/game",
    "/studio%2fgame",
    "/studio/\\api",
    "/studio/_api/motion/__od/motion/file.js",
  ])
    expect((await fixture.read(path, headers(path))).status).toBeGreaterThanOrEqual(400);
  expect(send).not.toHaveBeenCalled();
});

it.each([true, false])(
  "keeps original Game pages distinct from standalone documents (mount %s)",
  async (game) => {
    enable();
    const send = vi.fn<(request: Request) => Promise<Response>>(
      async (request: Request) => new Response(new URL(request.url).pathname),
    );
    using fixture = await productionFixture(
      { ...flags, game },
      { registry: { products: [] }, deployment: "prod", fetch: send },
    );
    const path = studioGame.home;
    const editor = "/editor/12345678-abcd-4321-89ab-123456789abc";
    const alias = "/studio" + editor + "?view=1";
    const resolved = await fixture.read(alias, headers(alias));
    const canonical = studioGame.mountBase + editor;
    expect(resolved).toMatchObject(
      game
        ? { status: 307, headers: { location: canonical + "?view=1" } }
        : { status: 200, body: editor },
    );
    expect(resolved.headers["cache-control"]).toContain("no-store");
    expect(await fixture.read(canonical, headers(canonical))).toMatchObject(
      game ? { status: 503 } : { status: 200, body: editor },
    );
    const doc = await fixture.read(path, headers(path));
    expect(doc).toMatchObject(game ? { status: 503 } : { status: 200, body: "/game/" });
    expect((await fixture.read(path, { ...headers(path), accept: "application/json" })).body).toBe(
      game ? "/studios/game/" : "/game/",
    );
  },
);

it.each([studioMotion, studioGame])(
  "separates $studio HTML, versioned assets, registry and session cookies",
  async (app) => {
    const callback = studioOrigin + app.services.auth + "/callback/local";
    enable({ callbacks: { [app.studio]: callback } });
    using temp = tempDirectory("studio-http-");
    const delivery = await deliveryFixture(temp.path, undefined, "export function mount(){}");
    const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) => {
      if (new URL(request.url).pathname === "/auth/login")
        return new Response(null, {
          status: 302,
          headers: [
            ["location", app.home + "?done=1"],
            ["set-cookie", "om_session=new; Domain=.open-design.ai; Path=/"],
            ["set-cookie", "omm_session=new; Domain=.open-design.ai; Path=/"],
          ],
        });
      return identity();
    });
    using fixture = await productionFixture(flags, { ...delivery.mounted, fetch: send });
    const read = (path: string) => fixture.read(path, { ...headers(path), cookie });
    const motion = app === studioMotion;
    const legacy = motion ? "/motion" : "/studios/game";
    const product = motion ? services.motion : services.service;
    const expected = motion ? "omm_session" : "om_session";
    const version = delivery[app.studio].version;
    const entry = app.shellAssetPrefix + motionReleaseBase(version, app.studio) + "App.js";
    const page = await read(app.mountBase + "/editor/a?key=a+b");
    expect(page.status).toBe(200);
    expect(page.body).toContain(entry);
    expect(page.body).toContain(app.services.product);
    expect(page.headers["cache-control"]).toContain("no-store");
    expect((await fixture.read(legacy)).body).toContain(version);
    expect((await read(entry)).headers["cache-control"]).toContain("immutable");
    expect((await read(entry.replace(version, "0".repeat(64)))).status).toBe(404);
    expect((await read(entry + ".map")).status).toBe(404);
    const registry = await read(app.serviceBase + "/__od/registry");
    expect(registry.headers["cache-control"]).toContain("no-store");
    expect(JSON.parse(registry.body)).toMatchObject({ ...app, products: [{ name: app.studio }] });
    expect(send).not.toHaveBeenCalled();
    const session = await read(app.serviceBase + (motion ? "/session" : "/account/summary"));
    expect(session.status).toBe(200);
    expect(session.headers["cache-control"]).toContain("no-store");
    expect(send.mock.lastCall?.[0].url).toBe(product + "/auth/me");
    const login = await read(app.services.auth + "/login?returnTo=%2Foutside");
    expect(login.headers.location).toBe(app.home + "?done=1");
    expect(login.headers["set-cookie"]).toEqual([
      expected +
        "=new; Secure; HttpOnly; SameSite=Lax; Path=" +
        (motion ? app.serviceBase : "/studio"),
    ]);
    const request = send.mock.lastCall![0];
    expect(request.headers.get("cookie")).toBe(expected + "=" + app.studio);
    expect(request.headers.get("x-od-public-origin")).toBe(motion ? null : studioOrigin);
    expect(request.headers.get("x-od-oidc-callback")).toBe(callback);
    expect(new URL(request.url).searchParams.get("returnTo")?.startsWith(app.mountBase)).toBe(true);
    expect((await read(app.services.auth + "/callback")).status).toBe(404);
    await read(new URL(callback).pathname + "?state=a");
    expect(send.mock.lastCall?.[0].url).toBe(product + "/auth/callback?state=a");
  },
);

it("keeps the Motion backend path and drops credentials from public assets", async () => {
  enable();
  using temp = tempDirectory("studio-service-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => identity());
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const read = (path: string) => fixture.read(path, { ...headers(path), cookie });
  const app = studioMotion;
  const product = services.motion;

  const projects = app.services.product + "/projects?x=1";
  expect((await fixture.read(projects, headers(projects))).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
  await read(projects);
  expect(send.mock.lastCall?.[0].url).toBe(product + "/motion-api/projects?x=1");
  await read(app.shellAssetPrefix + "/design-system/icons.svg");
  expect(send.mock.lastCall?.[0].url).toBe(product + "/design-system/icons.svg");
  expect(send.mock.lastCall?.[0].headers.has("cookie")).toBe(false);
});

function identity() {
  return Response.json({
    authenticated: true,
    authMode: "oidc",
    authMethod: "session_cookie",
    user: { id: "me", appUserId: "a" },
    activeWorkspaceId: "ws",
    workspaces: [{ id: "ws", externalWorkspaceId: "shared" }],
  });
}

it("strips the site API and build prefixes and never exposes the other app's cookies", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async (request: Request) =>
      new Response(request.url, { headers: { "set-cookie": "om_session=refresh; Path=/" } }),
  );
  using fixture = await productionFixture(
    flags,
    { registry: { products: [] }, deployment: "prod", fetch: send },
    (req, res) => res.end(req.headers["x-od-public-origin"] ?? "absent"),
  );
  for (const path of [
    "/motion-api/a",
    "/cloud-api/games",
    "/api/media?a=1",
    "/connect",
    "/share/path",
  ]) {
    const url = "/studio/_api/site" + path;
    const reply = await fixture.read(
      url,
      { ...headers(url), cookie, origin: studioOrigin },
      "POST",
    );
    expect(reply.body).toBe(services.service + path);
    expect(reply.headers["cache-control"]).toContain("no-store");
    expect(reply.headers["set-cookie"]).toEqual([
      "om_session=refresh; Secure; HttpOnly; SameSite=Lax; Path=/studio",
    ]);
    const upstream = send.mock.lastCall![0];
    expect(upstream.headers.get("x-od-public-origin")).toBe(studioOrigin);
    expect(upstream.headers.get("cookie")).toBe("om_session=game");
  }
  const file = "/studio-assets/game/build-1122/assets/index.js?q=v";
  const asset = await fixture.read(file, { ...headers(file), cookie });
  expect(asset.body).toBe(services.service + "/assets/index.js?q=v");
  expect(asset.headers["set-cookie"]).toBeUndefined();
  expect(send.mock.lastCall![0].headers.has("cookie")).toBe(false);
  expect((await fixture.read("/", { "x-od-public-origin": studioOrigin })).body).toBe("absent");
});
