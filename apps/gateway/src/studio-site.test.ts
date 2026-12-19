import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studioTasks, studioOwnerHeader, taskOwner } from "../../../registry/studio-sidebar.ts";
import { afterEach, expect, it, vi } from "vitest";
import { studioOrigin, studioGame, studioMotion } from "../../../registry/studio.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import { productionOrigin } from "../../../registry/production-site.ts";
import { motionReleaseBase } from "../../../registry/motion-delivery.ts";
import { deliveryFixture } from "../../../scripts/lib/production-delivery-fixture.ts";
import { productionFixture, direct, client } from "../../../scripts/lib/production-site-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { createGateway } from "./app.ts";
import { studioRedirects } from "./studio-redirect.ts";
import { readProductionSite } from "./env.ts";

const flags = { forward: true, game: true, motion: true };
const host = "studio-origin.example";
const config = {
  publicOrigin: studioOrigin,
  origin: "https://" + host,
  proxyChain: direct + ";10.2.0.0/24;10.1.0.0/24",
};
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
  { publicOrigin: "https://pr-659.open-design-landing-staging.pages.dev" },
  { publicOrigin: "https://other.invalid" },
  { publicOrigin: undefined },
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

it("keeps all Studio routes disabled when no site control is enabled", () => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", direct);
  for (const name of ["OD_PROD_FULL_SITE", "OD_PROD_MOTION_MOUNT", "OD_PROD_GAME_MOUNT"])
    vi.stubEnv(name, "0");
  enable();
  expect(readProductionSite).toThrow("OD_STUDIO_SITE requires site routing");
});

it("requires a single origin Host, exact proxy order, original target and same-origin writes", async () => {
  enable({ proxyChain: config.proxyChain + ",2a06:98c0::/29" });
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
    {
      "cf-connecting-ip": "2a06:98c0:3600::103",
      "x-forwarded-for": "2a06:98c0:3600::103, 10.1.0.2, 10.2.0.1",
      "x-od-studio-hop": "1",
    },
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
    expect(resolved).toMatchObject({ status: 200, body: editor });
    expect(resolved.headers.location).toBeUndefined();
    expect(send.mock.lastCall![0].url).toBe(services.service + editor + "?view=1");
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
    expect(JSON.parse(registry.body)).not.toHaveProperty("studioLegacyTest");
    const original = await fixture.read(legacy + "/_shell/__od/registry");
    expect(JSON.parse(original.body)).not.toHaveProperty("studioLegacyTest");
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

function identity(appUserId = "a", externalWorkspaceId = "shared") {
  return Response.json({
    authenticated: true,
    authMode: "oidc",
    authMethod: "session_cookie",
    user: { id: "me", appUserId },
    activeWorkspaceId: "ws",
    workspaces: [{ id: "ws", externalWorkspaceId }],
  });
}

it("strips the site API and build prefixes and never exposes the other app's cookies", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async (request: Request) =>
      new Response(request.url, {
        headers: { "set-cookie": "om_session=refresh; Path=/", "content-type": "text/javascript" },
      }),
  );
  using fixture = await productionFixture(
    flags,
    { registry: { products: [] }, deployment: "prod", fetch: send },
    (req, res) => res.end(req.headers["x-od-public-origin"] ?? "absent"),
  );
  for (const path of [
    "/motion-api/projects",
    "/cloud-api/games",
    "/api/runtime.js?a=1",
    "/connect/config",
    "/share/game/demo",
  ]) {
    const url = "/studio/_api/site" + path;
    const reply = await fixture.read(url, {
      ...headers(url),
      cookie,
      origin: studioOrigin,
      "x-od-game-user": "client",
      "x-od-game-workspace": "unverified",
      "x-local-workspace-id": "override",
      authorization: "unverified",
    });
    expect(reply.body).toBe(services.service + path);
    expect(reply.headers["cache-control"]).toContain("no-store");
    expect(reply.headers["set-cookie"]).toBeUndefined();
    const upstream = send.mock.lastCall![0];
    expect(upstream.headers.get("x-od-public-origin")).toBe(studioOrigin);
    expect(upstream.headers.get("cookie")).toBe("om_session=game");
    for (const key of [
      "x-od-game-user",
      "x-od-game-workspace",
      "x-local-workspace-id",
      "authorization",
    ])
      expect(upstream.headers.has(key)).toBe(false);
  }
  const file = "/studio-assets/game/build-1122/assets/index.js?q=v";
  const asset = await fixture.read(file, { ...headers(file), cookie });
  expect(asset.body).toBe(services.service + "/assets/index.js?q=v");
  expect(asset.headers["set-cookie"]).toBeUndefined();
  expect(send.mock.lastCall![0].headers.has("cookie")).toBe(false);
  expect((await fixture.read("/", { "x-od-public-origin": studioOrigin })).body).toBe("absent");
});

function siteOptions(send: (request: Request) => Promise<Response>) {
  return { deployment: "prod" as const, registry: { products: [] }, fetch: send };
}

it.each([undefined, "0"])(
  "preserves legacy request and response bytes except for public origin (%s)",
  async (value) => {
    vi.stubEnv("OD_STUDIO_SITE", value);
    const bytes = Buffer.from([0, 1, 2, 254, 255]);
    const requests: string[] = [];
    using fixture = await productionFixture(flags, undefined, (req, res) => {
      requests.push(JSON.stringify([req.method, req.url, req.rawHeaders]));
      res.sendDate = false;
      res
        .writeHead(201, {
          "content-type": "application/octet-stream",
          "set-cookie": "om_session=legacy; Path=/",
        })
        .end(bytes);
    });
    const path = "/api/demo?x=ab%2Bc&x=1";
    const original = { cookie, "x-custom": "legacy" };
    const clean = await fixture.read(path, original);
    const forged = await fixture.read(path, { ...original, "x-od-public-origin": studioOrigin });
    expect(clean.data).toEqual(bytes);
    expect(forged).toEqual(clean);
    expect(requests[1]).toBe(requests[0]);
    expect(requests[0]).not.toContain("x-od-public-origin");
    const send = vi.fn<(request: Request) => Promise<Response>>(async () => new Response(bytes));
    const app = createGateway({
      registry: { products: [{ name: "game", serviceUrl: "http://game.example" }] },
      fetch: send,
    });
    await app.request("/api/game/demo", { headers: { "x-od-public-origin": studioOrigin } });
    expect(send.mock.lastCall?.[0].headers.has("x-od-public-origin")).toBe(false);
  },
);

it("rejects network-path redirects and rewrites only the intended destinations", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>();
  using fixture = await productionFixture(flags, siteOptions(send));
  const path = studioGame.services.auth + "/login";
  const follow = (location: string) => {
    send.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
    return fixture.read(path, headers(path));
  };
  for (const origin of ["", studioOrigin, services.service, services.motion]) {
    const reply = await follow(origin + "//outside.invalid/x");
    expect(reply.status).toBe(502);
    expect(reply.headers.location).toBeUndefined();
  }
  for (const [raw, expected] of [
    ["/auth/login?x=1", studioGame.services.auth + "/login?x=1"],
    ["/cloud-api/games?x=1", "/studio/_api/site/cloud-api/games?x=1"],
    ["/editor", "/studio/editor"],
    ["/editor/demo?foo=1#clip", "/studio/editor/demo?foo=1#clip"],
    [
      "/editor/12345678-abcd-4321-89ab-123456789abc",
      "/studio/editor/12345678-abcd-4321-89ab-123456789abc",
    ],
  ] as const)
    expect((await follow(raw)).headers.location).toBe(expected);
});

it("binds production Studio redirects to the initiating route and logs no secrets", async () => {
  enable();
  using temp = tempDirectory("studio-redirect-");
  const { mounted } = await deliveryFixture(temp.path);
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const idp = "https://amr-api.open-design.ai";
  const authorize = idp + "/oauth/authorize?state=private";
  const handoff = idp + "/api/auth/one-tap/handoff?ticket=private";
  const preview = "/api/projects/p/preview";
  const previewOrigin = "https://preview.open-design.ai";
  const viewer = previewOrigin + preview + "?token=private";
  const composition = preview + "/comp/scenes/intro.html";
  const login = studioGame.services.auth + "/login";
  const service = studioMotion.serviceBase;
  let location = "";
  const send = async (request: Request) =>
    new URL(request.url).pathname === "/auth/me"
      ? identity()
      : new Response("private", {
          status: 302,
          headers: { location, "set-cookie": "om_session=private" },
        });
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const read = (path: string, to: string) => {
    location = to;
    return fixture.read(path, { ...headers(path), cookie });
  };
  expect((await read("/studio/", "/editor/hello")).headers.location).toBe("/studio/editor/hello");
  for (const app of [studioGame, studioMotion]) {
    const reply = await read(app.services.auth + "/login?returnTo=/studio/", authorize);
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(authorize);
  }
  expect((await read(service + "/auth/login", "callback?state=abc")).headers.location).toBe(
    service + "/auth/callback?state=abc",
  );
  const compatible = idp + "/api/auth/oauth2/authorize?state=abc";
  expect((await read(login, compatible)).headers.location).toBe(compatible);
  for (const path of [preview, preview + "/", preview + "/comp/", composition]) {
    const destination = previewOrigin + path + "?capture=1&pt=private";
    const reply = await read(service + path, destination);
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(destination);
  }
  expect((await read(service + "/auth/upgrade-handoff", handoff)).headers.location).toBe(handoff);
  const object =
    "https://refly-prod-openmotion-cas-186593931982.s3.us-east-1.amazonaws.com/media/a%20b?signature=private&part=1";
  const file = service + "/api/projects/p/thumbnail";
  for (const path of [
    "/motion-api/project-archives/archive/file",
    "/motion-api/assets/a/versions/v/file",
    "/motion-api/templates/t/poster",
    "/api/template-source/t/preview.png",
    "/api/projects/p/renders/file/movie.mp4",
    "/motion-api/exports/job/download",
    "/api/render/job/view",
    "/api/projects/p/thumbnail",
    "/api/projects/p/preview/clip.mp4",
    "/api/projects/p/preview/companion/clip.mp4",
  ]) {
    const reply = await read(service + path, object);
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(object);
    expect(reply.headers["cache-control"]).toContain("no-store");
  }
  for (const [path, to] of [
    [service + composition, object],
    [service + preview, object],
    [service + preview + "/", object],
    [service + preview + "/comp/", object],
    [service + preview + "/comp", object],
    [service + preview + "/comp", previewOrigin + preview + "/comp"],
    [service + composition, overlay.motionPreview + composition],
    [service + composition, previewOrigin + composition.replace("intro", "other")],
    [service + preview + "/clip.mp4", previewOrigin + preview + "/clip.mp4"],
    [file, overlay.motionStorage + "/media/a"],
    [file, object.replace(".us-east-1", "")],
    [file, object.replace(".us-east-1", ".us-west-2")],
    [file, object.replace(".amazonaws.com", ".amazonaws.com.invalid")],
    [file, object.replace("https:", "http:")],
    [file, object.replace("-cas-", "-other-")],
    [service + "/motion-api/projects", object],
    [studioMotion.services.auth + "/login", object],
    [login, object],
    ["/studio/", object],
    ["/studio/", "https://unlisted.invalid/next?code=private"],
    ["/studio/", authorize],
    ["/studio/path/auth/login", authorize],
    [login, "https://unlisted.invalid/next"],
    [login, "https://vela-api.powerformer.net/api/auth/oauth2/authorize"],
    [login, "https://amr-api.open-design.ai.invalid/oauth/authorize"],
    [login, "https://user@amr-api.open-design.ai/oauth/authorize"],
    [login, "https://amr-api.open-design.ai:444/oauth/authorize"],
    [login, "http://amr-api.open-design.ai/oauth/authorize"],
    [login, "//amr-api.open-design.ai/oauth/authorize"],
    [login, "blob:" + studioOrigin + "/unexpected"],
    [login, idp + "/other"],
    [login, handoff],
    [login, viewer],
    [studioMotion.services.auth + "/login", "https://checkout.stripe.com/checkout"],
    [studioMotion.services.auth + "/callback", authorize],
    [service + "/auth/upgrade-handoff", authorize],
    [service + preview, viewer.replace("/p/", "/q/")],
    [service + "/motion-api/projects", viewer],
    [studioGame.shellAssetPrefix + "/v1/assets/site.js", authorize],
    [studioGame.serviceBase + "/games/runtime-config", authorize],
  ] as const) {
    warn.mockClear();
    const reply = await read(path, to);
    expect(reply.status).toBe(502);
    expect(reply.headers.location).toBeUndefined();
    expect(reply.headers["set-cookie"]).toBeUndefined();
    expect(reply.headers["cache-control"]).toContain("no-store");
    expect(reply.body).not.toContain("private");
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain("studio_redirect_rejected");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|https:|state|ticket|token/u);
  }
});

it("allows only public build files and their matching media types", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>();
  using fixture = await productionFixture(flags, siteOptions(send));
  const file = (local: string) => {
    const path = studioGame.shellAssetPrefix + "/build-42/" + local;
    return fixture.read(path, headers(path));
  };
  for (const path of [
    "metrics",
    "livez",
    "status",
    "debug/profile.js",
    ".well-known/openid-configuration",
    "api/private.js",
    "assets/file.js.map",
    "assets/.env",
    "assets/a.html",
    "assets/secrets.xml",
    "assets/index.js/extra",
    "assets/%2e%2e/metrics",
  ]) {
    expect((await file(path)).status).toBeGreaterThanOrEqual(400);
  }
  expect(send).not.toHaveBeenCalled();
  for (const mime of [
    "text/plain",
    "application/octet-stream",
    "text/xml",
    "image/svg+xml",
    "text/html",
    "application/json",
    "",
  ]) {
    send.mockResolvedValueOnce(
      new Response(new Uint8Array([0]), { headers: mime ? { "content-type": mime } : {} }),
    );
    const reply = await file("assets/bundle.js");
    expect(reply.status).toBe(404);
    expect(reply.headers["cache-control"]).toContain("no-store");
  }
  for (const [name, mime] of [
    ["app.js", "application/javascript"],
    ["theme.css", "text/css"],
    ["icon.svg", "image/svg+xml"],
    ["font.woff2", "font/woff2"],
  ] as const) {
    send.mockResolvedValueOnce(new Response("data", { headers: { "content-type": mime } }));
    const accepted = await file("assets/" + name);
    expect(accepted.status).toBe(200);
    expect(accepted.headers["x-content-type-options"]).toBe("nosniff");
    expect(accepted.headers["content-security-policy"]).toBe(
      name.endsWith(".svg") ? "sandbox; default-src 'none'" : undefined,
    );
  }
});

it("rejects internal routes, identity assertions and method overrides before forwarding", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async () => new Response("unexpected"),
  );
  using fixture = await productionFixture(flags, siteOptions(send));
  const base = "/studio/_api/site";
  const path = base + "/cloud-api/games";
  for (const key of [
    "x-od-game-assertion",
    "x-http-method-override",
    "x-method-override",
    "x-http-method",
  ])
    expect((await fixture.read(path, { ...headers(path), [key]: "PATCH" })).status).toBe(400);
  for (const local of [
    "/cloud-api/model-catalog/search",
    "/motion-api/model-catalog/open",
    "/api/game/games",
    "/api/internal",
    "/connect/admin",
    "/auth/me",
    "/share/admin",
    "/cloud-api/games/model-preview-ticket",
    "/cloud-api/games/key/delete",
  ]) {
    expect((await fixture.read(base + local, headers(base + local))).status).toBe(404);
  }
  for (const method of ["POST", "PATCH", "DELETE", "PUT"])
    expect(
      (await fixture.read(path, { ...headers(path), origin: studioOrigin }, method)).status,
    ).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it.each([
  { motion: false, game: false, forward: true },
  { motion: false, game: true, forward: false },
  { motion: true, game: false, forward: false },
  { motion: true, game: true, forward: false },
  { motion: false, game: true, forward: true },
  { motion: true, game: false, forward: true },
])("bounds independent routes to enabled owners %j", async (switches) => {
  enable();
  using temp = tempDirectory("studio-switch-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async () => new Response("site", { headers: { "content-type": "text/javascript" } }),
  );
  using fixture = await productionFixture(switches, { ...mounted, fetch: send });
  const status = async (path: string) => (await fixture.read(path, headers(path))).status;
  for (const app of [studioMotion, studioGame]) {
    const enabled = switches[app.studio];
    expect(await status(app.home)).toBe(
      enabled || (app === studioGame && switches.forward) ? 200 : 404,
    );
    expect(await status(app.serviceBase + "/__od/registry")).toBe(enabled ? 200 : 404);
    for (const path of enabled
      ? []
      : [
          app.serviceBase + "/account/summary",
          app.shellAssetPrefix + "/assets/app-12345678.js",
          app.shellAssetPrefix + "/__od/releases/game/file.js",
        ])
      expect(await status(path)).toBe(404);
  }
  for (const path of [
    "/studio/",
    "/studio/_api/site/cloud-api/games",
    "/studio-assets/game/build/assets/index.js",
  ])
    expect(await status(path)).toBe(switches.forward ? 200 : 404);
});

it("keeps protocol endpoints off Studio and limits cross-site reads to exact login and callbacks", async () => {
  enable();
  using temp = tempDirectory("studio-protocol-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => identity());
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  for (const base of [studioMotion.serviceBase, "/studio/_api/site", "/studio"]) {
    for (const local of [
      "/mcp",
      "/oauth/authorize",
      "/oauth/token",
      "/.well-known/oauth-authorization-server",
    ]) {
      const path = base + local;
      for (const method of ["GET", "POST"])
        expect((await fixture.read(path, headers(path), method)).status).toBe(404);
    }
  }
  const cross = (path: string) =>
    fixture.read(path, { ...headers(path), "sec-fetch-site": "cross-site" });
  for (const app of [studioMotion, studioGame]) {
    expect((await cross(app.services.auth + "/silent-complete")).status).toBe(403);
    for (const name of ["/login", "/callback"])
      expect((await cross(app.services.auth + name)).status).toBe(200);
  }
  expect((await cross(studioMotion.services.product + "/other/auth/login")).status).toBe(403);
  expect((await cross("/studio/_api/site/share/other/auth/login")).status).toBeGreaterThanOrEqual(
    400,
  );
  for (const tail of ["_svc/x", "_shell", "_api/auth", "_SVC", "_shell/session"]) {
    const path =
      studioMotion.services.auth +
      "/login?returnTo=" +
      encodeURIComponent(studioMotion.home + tail);
    await fixture.read(path, headers(path));
    expect(new URL(send.mock.lastCall![0].url).searchParams.get("returnTo")).toBe(
      studioMotion.home,
    );
  }
});

it("checks Game ownership on writes and billing and keeps locale retrieval anonymous", async () => {
  enable();
  using temp = tempDirectory("studio-game-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) =>
    request.url.endsWith("/auth/me") ? identity() : Response.json({ ok: true }),
  );
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const owner = { "x-od-game-user": "me", "x-od-game-workspace": "ws" };
  for (const [method, local, target] of [
    ["PUT", "/games/demo/tuning/draft", "/cloud-api/games/demo/tuning/draft"],
    ["GET", "/account/billing", "/motion-api/account/summary"],
  ] as const) {
    const path = studioGame.serviceBase + local;
    const call = (extra = {}) =>
      fixture.read(path, { ...headers(path), origin: studioOrigin, ...extra }, method);
    expect((await call(owner)).status).toBe(401);
    expect((await call({ cookie })).status).toBe(403);
    for (const key of Object.keys(owner))
      expect((await call({ cookie, ...owner, [key]: "wrong" })).status).toBe(403);
    expect((await call({ cookie, ...owner })).status).toBe(200);
    const sent = send.mock.lastCall![0];
    expect(sent.url).toBe(services.service + target);
    expect(sent.headers.get("cookie")).toBe("om_session=game");
    expect(sent.headers.get("x-od-public-origin")).toBe(studioOrigin);
  }
  const local = "/games/locales/" + "a".repeat(64) + ".json";
  const path = studioGame.serviceBase + local;
  expect((await fixture.read(path, { ...headers(path), cookie })).status).toBe(200);
  expect(send.mock.lastCall![0].url).toBe(services.service + "/cloud-api" + local);
  expect(send.mock.lastCall![0].headers.has("cookie")).toBe(false);
  expect((await fixture.read(path + "?x", headers(path + "?x"))).status).toBe(404);
});

it("clears only the signing-out application's cookies under their original Path", async () => {
  enable();
  using temp = tempDirectory("studio-logout-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(async () =>
    Response.json(
      { ok: true },
      {
        headers: [
          ["set-cookie", "omm_session=; Max-Age=0; Path=/"],
          ["set-cookie", "om_session=; Max-Age=0; Path=/"],
        ],
      },
    ),
  );
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  for (const [base, name, service, scope, value] of [
    [studioGame.services.auth, "om_session", services.service, "/studio", "game"],
    [studioMotion.serviceBase, "omm_session", services.motion, studioMotion.serviceBase, "motion"],
  ] as const) {
    const path = base + "/logout";
    const result = await fixture.read(
      path,
      { ...headers(path), cookie, origin: studioOrigin },
      "POST",
    );
    expect(result.status).toBe(200);
    expect(result.headers["set-cookie"]).toEqual([
      name + "=; Max-Age=0; Secure; HttpOnly; SameSite=Lax; Path=" + scope,
    ]);
    const sent = send.mock.lastCall![0];
    expect(sent.url).toBe(service + "/auth/logout");
    expect(sent.headers.get("cookie")).toBe(name + "=" + value);
  }
});

const gameAmr = studioGame.services.auth + "/amr-session";
const sync = gameAmr + "/sync";
const complete = gameAmr + "/complete";
const ticketPath = "/api/auth/one-tap/handoff?ticket=fixture";
const amrOrigin = "https://amr-api.open-design.ai";

it("routes only same-origin GETs to the two Game AMR endpoints and isolates cookies", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>();
  using fixture = await productionFixture(flags, siteOptions(send));
  for (const path of [sync, complete]) {
    for (const method of ["HEAD", "POST", "OPTIONS"])
      expect(
        (await fixture.read(path, { ...headers(path), origin: studioOrigin }, method)).status,
      ).toBe(404);
    expect(
      (await fixture.read(path, { ...headers(path), "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
    for (const extra of ["/", "/more", "-suffix"])
      expect((await fixture.read(path + extra, headers(path + extra))).status).toBe(404);
  }
  expect(send).not.toHaveBeenCalled();
  const read = (path: string) =>
    fixture.read(path, {
      ...headers(path),
      cookie,
      "sec-fetch-site": "same-origin",
      "sec-fetch-dest": "iframe",
    });
  send.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: amrOrigin + ticketPath } }),
  );
  const redirect = await read(sync);
  expect(redirect.status).toBe(302);
  expect(redirect.headers.location).toBe(amrOrigin + ticketPath);
  const upstream = send.mock.lastCall![0];
  expect(upstream.url).toBe(services.service + "/auth/amr-session/sync");
  expect(upstream.headers.get("cookie")).toBe("om_session=game");
  expect(upstream.headers.get("sec-fetch-dest")).toBe("iframe");
  expect(redirect.headers["referrer-policy"]).toBe("no-referrer");
  expect(redirect.headers["cache-control"]).toContain("no-store");
  for (const result of ["skipped", "ok", "unavailable"]) {
    const local = "/auth/amr-session/complete?result=" + result;
    send.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: local } }));
    const back = await read(sync);
    expect(back.headers.location).toBe(complete + "?result=" + result);
    send.mockResolvedValueOnce(new Response("", { headers: { "content-type": "text/html" } }));
    const page = await read(back.headers.location!);
    expect(send.mock.lastCall![0].url).toBe(services.service + local);
    expect(page.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
    expect(page.headers["cache-control"]).toContain("no-store");
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
  }
});

it("blocks other AMR redirects without reflecting tickets, bodies or cookies", async () => {
  enable();
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const send = vi.fn<(request: Request) => Promise<Response>>();
  using fixture = await productionFixture(flags, siteOptions(send));
  for (const [path, status, location] of [
    [sync, 307, amrOrigin + ticketPath],
    [sync, 301, amrOrigin + ticketPath],
    [sync, 302, "https://vela-api.powerformer.net" + ticketPath],
    [sync, 302, amrOrigin + ".invalid" + ticketPath],
    [sync, 302, "https://user@amr-api.open-design.ai" + ticketPath],
    [sync, 302, amrOrigin + ":444" + ticketPath],
    [sync, 302, amrOrigin + "/oauth/authorize"],
    [sync, 302, amrOrigin + "/api/auth/one-tap/handoff"],
    [sync, 302, amrOrigin + ticketPath + "&ticket=other"],
    [sync, 302, amrOrigin + ticketPath + "#other"],
    [sync, 302, "/auth/login"],
    [sync, 302, "/auth/amr-session/complete?result=ok&ticket=fixture"],
    [complete, 302, amrOrigin + ticketPath],
    [complete, 302, "/auth/login"],
  ] as const) {
    send.mockResolvedValueOnce(
      new Response("private", {
        status,
        headers: { location, "set-cookie": "om_session=private" },
      }),
    );
    const response = await fixture.read(path, headers(path));
    expect(response.status).toBe(502);
    expect(response.headers.location).toBeUndefined();
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.body).not.toContain("private");
  }
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/ticket|fixture|private|https:/u);
});

it.each([undefined, "sm"] as const)("uses only the configured Test AMR origin for %s", (target) => {
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const redirect = studioRedirects(
    { ...flags, test: true, ...(target && { testTarget: target }), trusted: [] },
    new URL("https://studio.example"),
    new Set(),
  );
  const check = (provider: string) =>
    redirect(
      new Response(null, { status: 302, headers: { location: provider + ticketPath } }),
      "GET",
      "/auth/amr-session/sync",
      false,
    );
  expect(check("https://vela-api.powerformer.net")).toBe(true);
  expect(check(amrOrigin)).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
});

it.each(
  [studioMotion, studioGame].flatMap((app) =>
    ["same-site", "cross-site"].map((source) => ({ app, source })),
  ),
)(
  "ends a redirected $source $app.studio iframe without forwarding credentials",
  async ({ app, source }) => {
    enable();
    const send = vi.fn<(request: Request) => Promise<Response>>();
    using fixture = await productionFixture(flags, siteOptions(send));
    const path = app.services.auth + "/silent-complete?od_sso=login_required";
    const frame = {
      ...headers(path),
      cookie,
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": source,
    };
    const response = await fixture.read(path, frame);
    expect(response.status).toBe(200);
    expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.body).not.toContain("login_required");
    expect((await fixture.read(path, { ...frame, "sec-fetch-dest": "document" })).status).toBe(403);
    expect((await fixture.read(path, { ...frame, origin: "https://foreign.example" })).status).toBe(
      403,
    );
    expect(send).not.toHaveBeenCalled();
  },
);

it("keeps a stricter upstream frame denial on Game completion", async () => {
  enable();
  using fixture = await productionFixture(
    flags,
    siteOptions(async () => new Response("", { headers: { "x-frame-options": "DENY" } })),
  );
  const reply = await fixture.read(complete, headers(complete));
  expect(reply.headers["x-frame-options"]).toBe("DENY");
  expect(reply.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
});

it("keeps Game silent completion separate from interactive and popup login returns", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) =>
    Response.json({ path: new URL(request.url).pathname }),
  );
  using fixture = await productionFixture(flags, siteOptions(send));
  const auth = studioGame.services.auth;
  const silentReturn = auth + "/silent-complete";
  const deep = studioGame.home + "?game=community-demo#play";
  for (const [target, params, expected] of [
    [silentReturn, "prompt=none", silentReturn],
    [silentReturn, "prompt=login", studioGame.home],
    [silentReturn, "prompt=none&popup=1", studioGame.home],
    [silentReturn + "/other", "prompt=none", studioGame.home],
    [deep, "popup=1&popup_id=demo", deep],
    [deep, "hook_id=header_signin", deep],
  ] as const) {
    const path = auth + "/login?" + new URLSearchParams({ returnTo: target }) + "&" + params;
    expect((await fixture.read(path, headers(path))).status).toBe(200);
    const upstream = new URL(send.mock.lastCall![0].url);
    expect(upstream.pathname).toBe("/auth/login");
    expect(upstream.searchParams.get("returnTo")).toBe(expected);
    for (const [key, value] of new URLSearchParams(params))
      expect(upstream.searchParams.get(key)).toBe(value);
  }
});

it("permits anonymous Game trials and play counts only under Studio's guest policy", async () => {
  enable();
  using temp = tempDirectory("studio-guest-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) =>
    request.url.endsWith("/auth/me") ? identity() : Response.json({ ok: true }),
  );
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const post = (suffix: string, extra = {}) => {
    const path = studioGame.serviceBase + "/games/" + suffix;
    return fixture.read(path, { ...headers(path), origin: studioOrigin, ...extra }, "POST");
  };
  expect((await post("demo/play")).status).toBe(200);
  expect(send.mock.lastCall![0].headers.has("cookie")).toBe(false);
  expect((await post("random-trial")).status).toBe(400);
  expect((await post("demo/play", { cookie })).status).toBe(403);
  expect((await post("demo/play", { "x-od-game-user": "me" })).status).toBe(401);
  expect((await post("demo/play", { "x-od-game-workspace": "ws" })).status).toBe(401);
  expect((await post("demo/play", { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await post("demo/reaction")).status).toBe(401);
});

it("checks both owners before and after reading private Studio tasks", async () => {
  enable();
  let account = "a",
    workspace = "shared",
    switched = false,
    reads = 0;
  using fixture = await productionFixture(flags, {
    registry: { products: [] },
    deployment: "prod",
    fetch: async (request) => {
      const url = new URL(request.url);
      const motion = url.origin === services.motion;
      expect(request.headers.get("cookie")).toBe(motion ? "omm_session=motion" : "om_session=game");
      expect(request.headers.has("authorization")).toBe(false);
      expect(request.headers.has(studioOwnerHeader)).toBe(false);
      if (url.pathname === "/auth/me") return motion ? identity() : identity(account, workspace);
      expect(url.href).toBe(services.service + "/cloud-api/super-agent/chats");
      reads++;
      if (switched) workspace = "changed";
      return Response.json({
        conversations: [{ title: "private" }],
        externalTasks: [{ title: "external" }],
      });
    },
  });
  const read = (jar = cookie, owner = taskOwner("a", "ws")) =>
    fixture.read(studioTasks, {
      ...headers(studioTasks),
      cookie: jar,
      [studioOwnerHeader]: owner,
      authorization: "ignored",
    });
  for (const jar of ["", "om_session=game", "omm_session=motion"])
    expect((await read(jar)).status).toBe(401);
  expect((await read(cookie, taskOwner("other", "ws"))).status).toBe(403);
  account = "other";
  expect((await read()).status).toBe(403);
  account = "a";
  workspace = "other";
  expect((await read()).status).toBe(403);
  workspace = "";
  expect((await read()).status).toBe(403);
  expect(reads).toBe(0);
  workspace = "shared";
  const result = await read();
  expect(result.headers["cache-control"]).toContain("no-store");
  expect(JSON.parse(result.body)).toEqual({ conversations: [{ title: "private" }] });
  switched = true;
  const mismatch = await read();
  expect(mismatch.status).toBe(403);
  expect(mismatch.body).not.toContain("private");
  expect(reads).toBe(2);
});

it.each([
  ["disconnect", 502],
  ["timeout", 502],
  ["overload", 502],
  ["expired", 403],
  ["identity down", 503],
  ["identity lost on retry", 503],
  ["switched on retry", 403],
] as const)("rechecks the task owner when the list fails (%s)", async (scenario, status) => {
  enable();
  let lists = 0,
    checks = 0;
  using fixture = await productionFixture(flags, {
    registry: { products: [] },
    deployment: "prod",
    fetch: async (request) => {
      if (new URL(request.url).pathname === "/auth/me") {
        checks++;
        if (scenario === "identity down" || (lists && scenario === "identity lost on retry"))
          throw new Error("identity unavailable");
        return lists && scenario === "switched on retry" ? identity("changed") : identity();
      }
      lists++;
      if (scenario === "timeout") throw new DOMException("list timeout", "TimeoutError");
      if (scenario === "overload") return new Response(null, { status: 503 });
      if (scenario === "expired") return new Response(null, { status: 401 });
      throw new Error("connection reset");
    },
  });
  const result = await fixture.read(studioTasks, {
    ...headers(studioTasks),
    cookie,
    [studioOwnerHeader]: taskOwner("a", "ws"),
  });
  expect(result.status).toBe(status);
  expect(lists).toBe(scenario === "identity down" ? 0 : 1);
  expect(checks).toBe(lists ? 4 : 2);
  expect(result.headers["cache-control"]).toContain("no-store");
});

it("allows exact sidebar HTML pages and rejects task writes, queries and aliases", async () => {
  enable();
  using fixture = await productionFixture(flags, {
    registry: { products: [] },
    deployment: "prod",
    fetch: async (request) => new Response(request.url),
  });
  const read = (path: string, method = "GET", accept = "text/html") =>
    fixture.read(path, { ...headers(path), cookie, origin: studioOrigin, accept }, method);
  for (const path of [
    "/assets",
    "/studios/3d",
    "/studios/shorts",
    "/studios/marketing",
    "/studios/explainer",
  ]) {
    expect((await read("/studio" + path)).body).toBe(services.service + path);
    expect((await read("/studio" + path, "GET", "image/png")).status).toBe(404);
    expect((await read("/studio" + path + "/app.js")).status).toBe(404);
  }
  for (const target of [
    studioTasks + "/abc",
    studioTasks + "?id=one",
    studioTasks + "/",
    "/studio/_api/site/cloud-api/super-agent/chats",
  ])
    expect((await read(target)).status).toBe(404);
  for (const method of ["POST", "DELETE", "PATCH", "HEAD"])
    expect((await read(studioTasks, method)).status).toBe(404);
});

it("limits guest Motion reads to the runtime, catalog and public template artwork", async () => {
  enable();
  using temp = tempDirectory("studio-motion-guest-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request) =>
    new URL(request.url).pathname === "/auth/me"
      ? new Response(null, { status: 401 })
      : new Response("public", { headers: { "set-cookie": "omm_session=unexpected; Path=/" } }),
  );
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const read = (local: string, method = "GET") => {
    const path = studioMotion.serviceBase + local;
    return fixture.read(
      path,
      {
        ...headers(path),
        cookie,
        origin: studioOrigin,
        authorization: "Bearer ignored",
        "x-om-workspace-id": "other",
      },
      method,
    );
  };
  const runtime = "/api/motion/runtime-config";
  const poster = "/api/templates/public_1-a/poster";
  for (const path of [
    runtime,
    "/motion-api/template-catalog?limit=2",
    poster,
    "/api/templates/t/preview",
  ]) {
    for (const method of ["GET", "HEAD"]) {
      const result = await read(path, method);
      expect(result.status).toBe(200);
      expect(result.headers["set-cookie"]).toBeUndefined();
      const request = send.mock.lastCall![0];
      expect(request.url).toBe(services.motion + path);
      for (const header of ["authorization", "cookie", "x-om-workspace-id"])
        expect(request.headers.has(header)).toBe(false);
    }
    expect((await read(path, "POST")).status).toBe(401);
  }
  for (const path of [
    runtime + "/",
    poster + "/file",
    "/api/templates/-invalid/preview",
    "/api/templates/t/source/a",
    "/motion-api/projects",
    "/api/projects/private/preview",
    "/motion-api/account/summary",
  ])
    expect((await read(path)).status).toBe(401);
  for (const method of ["POST", "PUT", "DELETE"])
    expect((await read("/motion-api/projects/private", method)).status).toBe(401);
  expect(send.mock.calls.filter(([request]) => !request.url.endsWith("/auth/me"))).toHaveLength(8);
});

it("never forwards project preview ticket requests without a valid Motion session", async () => {
  enable();
  using temp = tempDirectory("studio-motion-ticket-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async () => new Response(null, { status: 401 }),
  );
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const path = studioMotion.services.product + "/preview/open?projectId=private";
  const base = { ...headers(path), origin: studioOrigin };
  expect((await fixture.read(path, base, "POST")).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
  expect(
    (await fixture.read(path, { ...base, cookie: "omm_session=expired" }, "POST")).status,
  ).toBe(401);
  expect(send.mock.calls.map(([request]) => request.url)).toEqual([services.motion + "/auth/me"]);
});

it("restricts anonymous template redirects to Studio storage and preserves signed-in reads", async () => {
  enable();
  using temp = tempDirectory("studio-motion-media-");
  const { mounted } = await deliveryFixture(temp.path);
  const object = services.motionStorage + "/public/cover.webp";
  const redirect = (location = object) =>
    new Response(null, { status: 302, headers: { location } });
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => redirect());
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const poster = studioMotion.serviceBase + "/api/templates/t/poster";
  const runtime = studioMotion.serviceBase + "/api/motion/runtime-config";
  for (const method of ["GET", "HEAD"]) {
    for (const kind of ["poster", "preview"]) {
      const path = studioMotion.serviceBase + "/api/templates/t/" + kind;
      const allowed = await fixture.read(path, headers(path), method);
      expect(allowed.status).toBe(302);
      expect(allowed.headers.location).toBe(object);
      expect(allowed.headers["cache-control"]).toContain("no-store");
      for (const location of ["/auth/login", "https://other.invalid/t", object + "#fragment"]) {
        send.mockResolvedValueOnce(redirect(location));
        expect((await fixture.read(path, headers(path), method)).status).toBe(502);
      }
      send.mockResolvedValueOnce(
        new Response(null, { status: 307, headers: { location: object } }),
      );
      expect((await fixture.read(path, headers(path), method)).status).toBe(502);
    }
  }
  const file = studioMotion.serviceBase + "/api/projects/p/thumbnail";
  send.mockResolvedValueOnce(identity());
  expect((await fixture.read(file, { ...headers(file), cookie }, "HEAD")).status).toBe(502);
  send.mockResolvedValueOnce(redirect("/studio/motion/"));
  expect((await fixture.read(runtime, headers(runtime))).status).toBe(502);
  send.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await fixture.read(poster, { ...headers(poster), cookie })).status).toBe(503);
  send.mockResolvedValueOnce(identity());
  expect((await fixture.read(poster, { ...headers(poster), cookie })).status).toBe(302);
  expect(send.mock.lastCall![0].headers.get("cookie")).toBe("omm_session=motion");
});

it("normalizes the root and keeps unknown Game paths out of the mounted shell", async () => {
  enable();
  const send = vi.fn<(req: Request) => Promise<Response>>(
    async (req: Request) => new Response(new URL(req.url).pathname),
  );
  using temp = tempDirectory("studio-game-routes-");
  const { mounted } = await deliveryFixture(temp.path, undefined, "export function mount(){}");
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const read = (path: string, method = "GET") => fixture.read(path, headers(path), method);
  for (const method of ["GET", "HEAD"]) {
    const search = "?tag=a+b&tag=x%20y&path=%2F";
    const root = await read("/studio" + search, method);
    expect(root).toMatchObject({ status: 307, headers: { location: "/studio/" + search } });
    for (const suffix of [
      "unknown",
      "shorts",
      "arcade",
      "route-review-missing",
      "play",
      "editor/a/b",
      "play/a.js",
      "play/%20demo",
      "app/unknown",
      "text-to-video/extra",
      "_shell/healthz",
    ])
      expect((await read("/studio/game/" + suffix, method)).status).toBe(404);
  }
  expect((await read("/studio", "POST")).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
  for (const name of ["text-to-video", "image-to-video", "app/", "app/explore", "app/editor/id"]) {
    const result = await read("/studio/game/" + name + "?a=%2B");
    expect(result).toMatchObject({ status: 200, body: "/studios/game/" + name });
    expect(send.mock.lastCall![0].url).toBe(services.service + result.body + "?a=%2B");
  }
});

it("serves Game metadata and enforces anti-framing on both document mounts only", async () => {
  enable();
  using temp = tempDirectory("studio-game-head-");
  const delivery = await deliveryFixture(temp.path, undefined, "export function mount(){}");
  const meta = await readFile(
    new URL("../../shell/vite/motion-metadata.html", import.meta.url),
    "utf8",
  );
  await writeFile(join(temp.path, "index.html"), "<head>" + meta + '</head><div id="root"></div>');
  using fixture = await productionFixture(flags, delivery.mounted);
  for (const suffix of ["", "/", "/editor/demo", "/play/demo", "/explore"]) {
    const path = studioGame.mountBase + suffix;
    for (const reply of [
      await fixture.read("/studios/game" + suffix),
      await fixture.read(path, headers(path)),
    ]) {
      expect(reply.status).toBe(200);
      expect(reply.body).toContain("<title>OpenDesign — AI Game &amp; Video Studio</title>");
      expect(reply.body).not.toContain("OpenDesign Motion");
      expect(reply.body.match(/AI 游戏与视频创作工作室/gu)).toHaveLength(3);
      expect(reply.body.match(/OpenDesign — Create with your AI agent/gu)).toHaveLength(2);
      expect(reply.body).toContain('property="og:site_name" content="OpenDesign"');
      expect(reply.body).toContain("noindex, nofollow");
      expect(reply.headers["x-frame-options"]).toBe("DENY");
      expect(reply.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(Number(reply.headers["content-length"])).toBe(reply.data.length);
    }
  }
  const motion = await fixture.read(studioMotion.home, headers(studioMotion.home));
  expect(motion.body).toContain("<title>OpenDesign Motion");
});

it("opens only published templates via anonymous reads and local temporary redirects", async () => {
  enable();
  const card = { id: "glyph-garden", source: "template", status: "published" };
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => Response.json(card));
  using fixture = await productionFixture(flags, siteOptions(send));
  const open = (query: string, method = "GET") => {
    const path = "/studio/open" + query;
    return fixture.read(
      path,
      { ...headers(path), cookie, authorization: "Bearer ignored" },
      method,
    );
  };
  const game = "?product=game&template=glyph-garden&src=seo_template";
  for (const method of ["GET", "GET", "HEAD"]) {
    const result = await open(game, method);
    expect(result).toMatchObject({
      status: 302,
      headers: {
        location: "/studio/game/?game=glyph-garden&src=seo_template",
        "x-robots-tag": "noindex, nofollow",
        "cache-control": "private, no-store",
      },
    });
    const request = send.mock.lastCall![0];
    expect(request.url).toBe(services.service + "/cloud-api/games/glyph-garden/card");
    expect(request.method).toBe("GET");
    expect(request.headers.has("cookie")).toBe(false);
    expect(request.headers.has("authorization")).toBe(false);
  }
  expect(send).toHaveBeenCalledTimes(3);
  for (const patch of [{ id: "different" }, { source: "community" }, { status: "private" }]) {
    send.mockResolvedValueOnce(Response.json({ ...card, ...patch }));
    expect((await open(game)).status).toBe(404);
  }
  send.mockRejectedValueOnce(new Error("down"));
  expect((await open(game)).status).toBe(503);
  send.mockResolvedValueOnce(Response.json({ template: { id: "saas-landing" } }));
  expect((await open("?product=design&template=saas-landing")).headers.location).toBe(
    "/studio/design/?template=saas-landing",
  );
  const item = {
    id: "motion-c74e1725-6fd2-4885-be7f-f1f705e9af66",
    title: "Notion — Custom Agents",
  };
  const query = "?product=motion&template=notion-custom-agents";
  send.mockResolvedValueOnce(Response.json({ items: [item], next: null }));
  expect((await open(query)).headers.location).toBe("/studio/motion/?template=" + item.id);
  expect(send.mock.lastCall![0].url).toContain(
    services.motion + "/motion-api/template-catalog?query=notion+custom+agents",
  );
  send.mockResolvedValueOnce(Response.json({ items: [item, item] }));
  expect((await open(query)).status).toBe(409);
  send.mockResolvedValueOnce(Response.json({ items: [{ ...item, title: "Another" }] }));
  expect((await open(query)).status).toBe(404);
  const designSkill = "?product=design&skill=animate";
  send.mockResolvedValueOnce(Response.json({ skills: [{ id: "animate" }] }));
  expect((await open(designSkill)).headers.location).toBe("/studio/design/?skill=animate");
  send.mockResolvedValueOnce(Response.json({ skills: [] }));
  expect((await open("?product=design&skill=missing-7682")).status).toBe(404);
  send.mockClear();
  for (const missing of [
    "?product=motion&skill=unknown",
    "?product=game&skill=missing-7682",
    "?tool=text-to-video&prompt=missing-7682&model=invalid-7682",
  ])
    expect((await open(missing)).status).toBe(404);
  for (const [params, location] of [
    ["", "/studio/"],
    ["?product=game", "/studio/game/"],
    ["?product=game&skill=three-js", "/studio/skills/three-js?product=game"],
    ["?product=motion&skill=motionmaxxing", "/studio/motion/skills/motionmaxxing"],
    [
      "?tool=text-to-video&prompt=lunar-tracking-shot&model=seedance-2-5",
      "/studio/motion/create/text-to-video?cinemaTemplate=lunar-tracking-shot&model=doubao-seedance-2-5-260628",
    ],
  ] as const)
    expect(await open(params)).toMatchObject({ status: 302, headers: { location } });
  for (const bad of [
    game + "&template=again",
    game + "&product=design",
    game + "&skill=demo",
    game + "&next=https://example.org",
    "?tool=invalid",
    "?tool=text-to-video&model=invalid-7682",
    "?tool=text-to-image&model=seedance-2-5",
    "?tool=image-to-video&prompt=lunar-tracking-shot",
    "?product=game&tool=text-to-image",
    "?template=x",
    "?product=other",
    "?product=game&template=a%2Fb",
    "?product=motion&skill=..",
    "?src=" + "a".repeat(129),
  ])
    expect((await open(bad)).status).toBe(400);
  expect((await open(game, "POST")).status).toBe(404);
  expect((await open("/child")).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});
