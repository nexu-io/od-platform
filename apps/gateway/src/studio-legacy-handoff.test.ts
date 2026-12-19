import { once } from "node:events";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import {
  studioOrigin,
  studioGame,
  studioMotion,
  studioLegacyTestOrigin,
} from "../../../registry/studio.ts";
import { motionMount } from "../../../registry/shell-mount.ts";
import { deliveryFixture } from "../../../scripts/lib/production-delivery-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import services from "../../../registry/production-services.json" with { type: "json" };
import { productionOrigin } from "../../../registry/production-site.ts";
import {
  productionFixture,
  siteUpstream,
  direct,
  client,
} from "../../../scripts/lib/production-site-fixture.ts";
import { readProductionSite } from "./env.ts";
import { gameFullSite } from "./game-full-site.ts";
import { siteMount } from "./production-route.ts";
import { productionRequestListener } from "./production-site.ts";
import { observeRequest } from "./request-observation.ts";
import { testServices } from "./rehearsal.ts";
import { studioRedirects } from "./studio-redirect.ts";
import type { ProductionSite } from "./production-route.ts";

const flags = { forward: true, game: true, motion: true };
const host = "studio-origin.example";
const enable = () =>
  vi.stubEnv(
    "OD_STUDIO_SITE",
    JSON.stringify({
      publicOrigin: studioOrigin,
      origin: "https://" + host,
      proxyChain: direct + ";10.2.0.0/24;10.1.0.0/24",
    }),
  );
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
const navigation = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
const handoff = studioGame.services.auth + "/legacy-handoff";
const code = "C0DE-secret-handoff-value-0123456789abcdefgh";
const state = "om_legacy_handoff=state.L3N0dWRpby8";
afterEach(() => vi.unstubAllEnvs());

async function mountedService(request: Request) {
  if (new URL(request.url).pathname !== "/auth/me") return Response.json({ ok: true });
  return Response.json({
    authenticated: true,
    authMode: "oidc",
    authMethod: "session_cookie",
    user: { id: "me", appUserId: "a" },
    activeWorkspaceId: "ws",
    workspaces: [{ id: "ws", externalWorkspaceId: "shared" }],
  });
}

function redirect(location: string) {
  return new Response(null, { status: 302, headers: { location } });
}

async function redirectHome() {
  return new Response(null, { status: 302, headers: { location: "/studio/x" } });
}

function siteOptions(send: (request: Request) => Promise<Response>) {
  return { deployment: "prod" as const, registry: { products: [] }, fetch: send };
}

it("forwards the merged-host hand-off start and complete as top-level Game sign-in routes", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>();
  using fixture = await productionFixture(flags, siteOptions(send));
  const legacy =
    productionOrigin + "/auth/legacy-handoff?sh=" + "a".repeat(64) + "&returnTo=%2Fstudio%2Fx";
  send.mockResolvedValueOnce(
    new Response(null, {
      status: 302,
      headers: [
        ["location", legacy],
        [
          "set-cookie",
          "om_legacy_handoff=new.state; Max-Age=120; Path=/studio/_api/game/auth/legacy-handoff; HttpOnly; SameSite=Lax; Secure",
        ],
        ["set-cookie", "unrelated=1; Path=/"],
      ],
    }),
  );
  const start = handoff + "/start?returnTo=%2Fstudio%2Fx";
  const started = await fixture.read(start, {
    ...headers(start),
    ...navigation,
    "sec-fetch-site": "same-origin",
    cookie: "om_session=game; omm_session=motion",
  });
  expect(started.status).toBe(302);
  expect(started.headers.location).toBe(legacy);
  expect(started.headers["set-cookie"]).toEqual([
    "om_legacy_handoff=new.state; Max-Age=120; Secure; HttpOnly; SameSite=Lax; Path=" + handoff,
  ]);
  expect(started.headers["cache-control"]).toContain("no-store");
  expect(started.headers["referrer-policy"]).toBe("no-referrer");
  const sent = send.mock.lastCall![0];
  expect(sent.url).toBe(services.service + "/auth/legacy-handoff/start?returnTo=%2Fstudio%2Fx");
  expect(sent.headers.get("x-od-public-origin")).toBe(studioOrigin);
  expect(sent.headers.get("sec-fetch-mode")).toBe("navigate");
  expect(sent.headers.get("sec-fetch-dest")).toBe("document");
  expect(sent.headers.get("cookie")).toBe("om_session=game");

  const complete = handoff + "/complete?code=" + code;
  for (const [location, expected] of [
    ["/studio/editor/x", "/studio/editor/x"],
    ["/studio/editor/x#", "/studio/editor/x#"],
    ["/studio#", "/studio/#"],
  ] as const) {
    send.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: [
          ["location", location],
          [
            "set-cookie",
            "om_legacy_handoff=; Max-Age=0; Path=/studio/_api/game/auth/legacy-handoff",
          ],
          ["set-cookie", "om_session=fresh; Max-Age=600; Path=/studio; HttpOnly"],
        ],
      }),
    );
    const reply = await fixture.read(complete, {
      ...headers(complete),
      ...navigation,
      "sec-fetch-site": "same-site",
      cookie: state + "; om_session=old; unrelated=x",
    });
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(expected);
    expect(reply.headers["set-cookie"]).toEqual([
      "om_session=fresh; Max-Age=600; Secure; HttpOnly; SameSite=Lax; Path=/studio",
      "om_legacy_handoff=; Max-Age=0; Secure; HttpOnly; SameSite=Lax; Path=" + handoff,
    ]);
    const forwarded = send.mock.lastCall![0];
    expect(forwarded.url).toBe(services.service + "/auth/legacy-handoff/complete?code=" + code);
    expect(forwarded.headers.get("cookie")).toBe("om_session=old; " + state);
    expect(forwarded.headers.get("x-od-public-origin")).toBe(studioOrigin);
  }
  for (const site of ["cross-site", "same-site", "none"]) {
    send.mockResolvedValueOnce(new Response("refused", { status: 403 }));
    const iframe = await fixture.read(complete, {
      ...headers(complete),
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": site,
    });
    expect(iframe.status).toBe(403);
    expect(iframe.body).toBe("refused");
    expect(send.mock.lastCall![0].headers.get("sec-fetch-dest")).toBe("iframe");
  }
  send.mockResolvedValueOnce(new Response("refused", { status: 403 }));
  const fetched = await fixture.read(complete, {
    ...headers(complete),
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    "sec-fetch-site": "same-origin",
  });
  expect(fetched.body).toBe("refused");
  expect(send.mock.lastCall![0].headers.get("sec-fetch-mode")).toBe("cors");
});

it("keeps the hand-off within its exact routes, methods and redirect targets", async () => {
  enable();
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const send = vi.fn<(request: Request) => Promise<Response>>();
  using fixture = await productionFixture(flags, siteOptions(send));
  for (const [path, method, extra] of [
    [handoff, "GET", navigation],
    [handoff + "/other", "GET", navigation],
    [handoff + "/start/x", "GET", navigation],
    [handoff + "/complete", "POST", { origin: studioOrigin, "sec-fetch-site": "same-origin" }],
    [handoff + "/start", "POST", { origin: studioOrigin, "sec-fetch-site": "same-origin" }],
    [handoff + "/complete", "HEAD", navigation],
    ["/studio/_api/site/auth/legacy-handoff/complete", "GET", navigation],
    ["/studio/auth/legacy-handoff/complete", "GET", navigation],
  ] as const)
    expect((await fixture.read(path, { ...headers(path), ...extra }, method)).status).toBe(404);
  const start = handoff + "/start";
  expect(
    (
      await fixture.read(start, {
        ...headers(start),
        ...navigation,
        "sec-fetch-site": "cross-site",
      })
    ).status,
  ).toBe(403);
  expect(send).not.toHaveBeenCalled();
  for (const location of [
    productionOrigin + "/auth/legacy-handoff/complete?code=" + code,
    productionOrigin + "/auth/other?code=" + code,
    "https://user@apps.open-design.ai/auth/legacy-handoff?code=" + code,
    "https://apps.open-design.ai.invalid/auth/legacy-handoff?code=" + code,
    "http://apps.open-design.ai/auth/legacy-handoff?code=" + code,
    studioLegacyTestOrigin + "/auth/legacy-handoff?code=" + code,
    "/studio/x?code=" + code,
    "/auth/legacy-handoff?code=" + code,
    "/auth/login?code=" + code,
    studioOrigin + "/studio/x?code=" + code,
    studioOrigin + "/studio/_api/game/auth/legacy-handoff/complete?code=" + code,
    services.service + "/studio/x?code=" + code,
    "https://" + host + "/studio/x?code=" + code,
    "https://amr-api.open-design.ai/oauth/authorize?code=" + code,
  ]) {
    warn.mockClear();
    send.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
    const reply = await fixture.read(start, { ...headers(start), ...navigation });
    expect(reply.status).toBe(502);
    expect(reply.headers.location).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).toContain("studio_redirect_rejected");
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/code|C0DE|legacy-handoff/u);
  }
  const complete = handoff + "/complete?code=" + code;
  send.mockResolvedValueOnce(
    new Response(null, {
      status: 302,
      headers: { location: productionOrigin + "/auth/legacy-handoff?sh=1" },
    }),
  );
  expect((await fixture.read(complete, { ...headers(complete), ...navigation })).status).toBe(502);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(code);
});

it("forwards the product library to the Game service with only its methods", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request) =>
    Response.json({ method: request.method, body: request.body ? await request.text() : null }),
  );
  using fixture = await productionFixture(flags, siteOptions(send));
  const base = "/studio/_api/site";
  const write = { origin: studioOrigin, "sec-fetch-site": "same-origin" };
  for (const [method, local] of [
    ["GET", "/motion-api/products"],
    ["POST", "/motion-api/products"],
    ["POST", "/motion-api/products/import"],
    ["PUT", "/motion-api/products/prod_1.a-b%3A2"],
    ["DELETE", "/motion-api/products/prod_1"],
  ] as const) {
    const path = base + local;
    const reply = await fixture.read(
      path,
      { ...headers(path), ...(method === "GET" ? {} : write), cookie: "om_session=game" },
      method,
    );
    expect([method, local, reply.status]).toEqual([method, local, 200]);
    const sent = send.mock.lastCall![0];
    expect(sent.method).toBe(method);
    expect(sent.url).toBe(services.service + local);
    expect(sent.headers.get("cookie")).toBe("om_session=game");
    expect(sent.headers.get("x-od-public-origin")).toBe(studioOrigin);
  }
  send.mockClear();
  for (const [method, local, extra] of [
    ["PATCH", "/motion-api/products", write],
    ["PUT", "/motion-api/products", write],
    ["DELETE", "/motion-api/products", write],
    ["GET", "/motion-api/products/prod_1", {}],
    ["POST", "/motion-api/products/prod_1", write],
    ["GET", "/motion-api/products/import", {}],
    ["PUT", "/motion-api/products/.hidden", write],
    ["PUT", "/motion-api/products/a/b", write],
    ["DELETE", "/motion-api/products/a%2Fb", write],
    ["HEAD", "/motion-api/products", {}],
    ["POST", "/motion-api/products/import/x", write],
  ] as const) {
    const path = base + local;
    expect(
      (await fixture.read(path, { ...headers(path), ...extra }, method)).status,
    ).toBeGreaterThanOrEqual(400);
  }
  const path = base + "/motion-api/products";
  expect((await fixture.read(path, headers(path), "POST")).status).toBe(403);
  expect(
    (
      await fixture.read(
        path,
        { ...headers(path), origin: studioOrigin, "sec-fetch-site": "same-site" },
        "POST",
      )
    ).status,
  ).toBe(403);
  expect(send).not.toHaveBeenCalled();
});

it("sends product library bodies upstream unchanged", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request) =>
    Response.json({ body: await request.text() }),
  );
  using fixture = await productionFixture(flags, siteOptions(send));
  const path = "/studio/_api/site/motion-api/products/import";
  const body = JSON.stringify({ products: [{ id: "p1", name: "One" }] });
  const req = fixture.start(
    path,
    {
      ...headers(path),
      origin: studioOrigin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    },
    "POST",
  );
  const received = once(req, "response");
  req.end(body);
  const [res] = (await received) as [IncomingMessage];
  const reply = { status: res.statusCode, body: (await buffer(res)).toString() };
  expect(reply.status).toBe(200);
  expect(JSON.parse(reply.body)).toEqual({ body });
});

it("passes the application-host hand-off page to Game without redirects or header changes", async () => {
  for (const studio of [false, true]) {
    if (studio) enable();
    const seen: Array<[string | undefined, IncomingMessage["headers"]]> = [];
    using fixture = await productionFixture(flags, undefined, (req, res) => {
      seen.push([req.url, req.headers]);
      if (req.headers["sec-fetch-dest"] !== "document") return res.writeHead(403).end("frame");
      if (req.method !== "GET") return res.writeHead(405).end();
      res.writeHead(200, { "content-type": "text/html" }).end("page");
    });
    const page = "/auth/legacy-handoff?sh=" + "a".repeat(64) + "&returnTo=%2Fstudio%2Fx";
    for (const path of [
      page,
      "/auth/legacy-handoff/start",
      "/auth/legacy-handoff/complete?code=x",
    ]) {
      const reply = await fixture.read(path, { ...navigation, "sec-fetch-site": "cross-site" });
      expect(reply.status).toBe(200);
      expect(reply.body).toBe("page");
      expect(reply.headers.location).toBeUndefined();
      expect(seen.at(-1)?.[0]).toBe(path);
      expect(seen.at(-1)?.[1]).toMatchObject({ ...navigation, "sec-fetch-site": "cross-site" });
    }
    const framed = await fixture.read(page, {
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "iframe",
    });
    expect(framed.status).toBe(403);
    expect(seen.at(-1)?.[1]["sec-fetch-dest"]).toBe("iframe");
    expect((await fixture.read(page, navigation, "POST")).status).toBe(405);
    vi.unstubAllEnvs();
  }
});

it("records neither the hand-off code nor its query on either host", async () => {
  enable();
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_FULL_SITE", "1");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", "1");
  vi.stubEnv("OD_PROD_GAME_MOUNT", "1");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", direct);
  using log = vi.spyOn(console, "log").mockImplementation(() => {});
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using upstream = await siteUpstream((_, res) =>
    res.writeHead(302, { location: "/studio/x" }).end(),
  );
  const production = readProductionSite()!;
  const site = gameFullSite(
    { production, upstream: upstream.address, mount: siteMount(production) },
    () => false,
  );
  const dispatch = productionRequestListener(siteOptions(redirectHome), production, false);
  const server = createServer((req, res) => {
    observeRequest(req, res, { env: "prod" }, "r1");
    if (!site.handle(req, res)) return dispatch(req, res);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const get = (path: string, extra: Record<string, string>) =>
      new Promise<number | undefined>((resolve, reject) =>
        httpRequest({ host: "127.0.0.1", port, path, headers: extra }, (res) => {
          res.resume();
          res.once("end", () => resolve(res.statusCode));
        })
          .on("error", reject)
          .end(),
      );
    const query = "?code=" + code;
    const complete = handoff + "/complete" + query;
    expect(await get(complete, { ...headers(complete), ...navigation })).toBe(302);
    const legacy = "/auth/legacy-handoff/complete" + query;
    expect(
      await get(legacy, {
        host: new URL(productionOrigin).host,
        "x-forwarded-for": client,
        ...navigation,
      }),
    ).toBe(302);
    await vi.waitFor(() => expect(log.mock.calls.length).toBeGreaterThanOrEqual(2));
    const lines = [...log.mock.calls, ...warn.mock.calls].map((call) => JSON.stringify(call));
    const events = lines.filter((line) => line.includes("http_request_completed"));
    expect(events).toHaveLength(2);
    for (const line of lines) {
      expect(line).not.toContain(code);
      expect(line).not.toContain("code=");
    }
  } finally {
    site.close();
    server.closeAllConnections();
    server.close();
  }
});

it("drops a client X-OD-Public-Origin on both hosts and sets only the configured Studio origin", async () => {
  enable();
  using temp = tempDirectory("studio-public-origin-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(mountedService);
  const original: IncomingMessage["headers"][] = [];
  using fixture = await productionFixture(flags, { ...mounted, fetch: send }, (req, res) => {
    original.push(req.headers);
    res.end("site");
  });
  const forged = { "x-od-public-origin": studioOrigin, cookie: "om_session=g; omm_session=m" };
  const reached = (from: number) => send.mock.calls.slice(from).map(([request]) => request);
  for (const path of [
    "/auth/legacy-handoff?sh=1",
    "/auth/game/me",
    "/api/game/games",
    motionMount.servicePrefix + "/motion-api/projects",
  ]) {
    const before = send.mock.calls.length;
    const reply = await fixture.read(path, { ...forged, accept: "application/json" });
    expect([path, reply.status]).toEqual([path, 200]);
    for (const request of reached(before))
      expect([request.url, request.headers.get("x-od-public-origin")]).toEqual([request.url, null]);
  }
  expect(original).toHaveLength(2);
  expect(send.mock.calls.length).toBeGreaterThanOrEqual(5);
  for (const received of original) expect(received["x-od-public-origin"]).toBeUndefined();
  for (const [path, target] of [
    [handoff + "/start", services.service + "/auth/legacy-handoff/start"],
    [studioGame.services.auth + "/me", services.service + "/auth/me"],
    ["/studio/_api/site/motion-api/products", services.service + "/motion-api/products"],
    [studioGame.serviceBase + "/games", services.service + "/cloud-api/games"],
    [studioMotion.serviceBase + "/motion-api/projects", services.motion + "/motion-api/projects"],
  ] as const) {
    const before = send.mock.calls.length;
    const reply = await fixture.read(path, {
      ...headers(path),
      ...forged,
      "x-od-public-origin": "https://forged.example",
      accept: "application/json",
    });
    expect([path, reply.status]).toEqual([path, 200]);
    const requests = reached(before);
    expect(requests.map((request) => request.url)).toContain(target);
    for (const request of requests)
      expect([request.url, request.headers.get("x-od-public-origin")]).toEqual([
        request.url,
        request.url.startsWith(services.service) ? studioOrigin : null,
      ]);
  }
  expect(send.mock.calls.length).toBeGreaterThanOrEqual(5);
});

it("publishes the Studio app, and so the Game API prefix, only on the Studio host", async () => {
  enable();
  using temp = tempDirectory("studio-registry-");
  const { mounted } = await deliveryFixture(temp.path);
  using fixture = await productionFixture(flags, mounted);
  const apps = await fixture.read("/studios/game/_shell/__od/registry", {
    accept: "application/json",
  });
  expect(apps.status).toBe(200);
  expect(JSON.parse(apps.body)).not.toHaveProperty("studio");
  const path = studioGame.serviceBase + "/__od/registry";
  const studio = await fixture.read(path, { ...headers(path), accept: "application/json" });
  expect(studio.status).toBe(200);
  expect(JSON.parse(studio.body)).toMatchObject({ studio: "game" });
});

it("translates the Studio Game API prefix into the same per-route allowlist", async () => {
  enable();
  using temp = tempDirectory("studio-game-api-");
  const { mounted } = await deliveryFixture(temp.path);
  const send = vi.fn<(request: Request) => Promise<Response>>(mountedService);
  using fixture = await productionFixture(flags, { ...mounted, fetch: send });
  const call = (method: string, local: string) => {
    const path = studioGame.serviceBase + local;
    return fixture.read(
      path,
      {
        ...headers(path),
        cookie: "om_session=g",
        origin: studioOrigin,
        "sec-fetch-site": "same-origin",
        "x-od-game-user": "me",
        "x-od-game-workspace": "ws",
        accept: "application/json",
      },
      method,
    );
  };
  for (const [method, local, target] of [
    ["GET", "/games", "/cloud-api/games"],
    ["GET", "/games/g1/card", "/cloud-api/games/g1/card"],
    ["DELETE", "/games/g1", "/cloud-api/games/g1"],
    ["POST", "/super-agent/chats", "/cloud-api/super-agent/chats"],
    ["GET", "/models", "/motion-api/models"],
  ] as const) {
    const reply = await call(method, local);
    expect([method, local, reply.status]).toEqual([method, local, 200]);
    const sent = send.mock.lastCall![0];
    expect([sent.method, sent.url]).toEqual([method, services.service + target]);
  }
  send.mockClear();
  for (const [method, local] of [
    ["GET", "/unlisted"],
    ["POST", "/games/g1/delete"],
    ["PUT", "/games/g1"],
    ["GET", "/model-catalog/search"],
    ["GET", "/auth/game/me"],
    ["GET", "/api/game/games"],
  ] as const) {
    const reply = await call(method, local);
    expect([method, local, reply.status]).toEqual([method, local, 404]);
  }
  expect(send.mock.calls.filter(([request]) => !request.url.endsWith("/auth/me"))).toEqual([]);
});

it("sends the sm Test hand-off start to the sm application host, not back to the Studio", () => {
  const sm = testServices("sm");
  const publicOrigin = new URL("https://pr-659.open-design-landing-staging.pages.dev");
  const internal = new Set([publicOrigin.origin, sm.service, sm.motion, sm.origin]);
  const site = { test: true, testTarget: "sm", trusted: [] } as unknown as ProductionSite;
  const check = studioRedirects(site, publicOrigin, internal);
  const page = sm.origin + "/auth/legacy-handoff?sh=" + "a".repeat(64) + "&returnTo=%2Fstudio";
  expect(check(redirect(page), "GET", "/auth/legacy-handoff/start", false)).toBe(true);
  expect(check(redirect(page), "GET", "/auth/legacy-handoff/complete", false)).toBeInstanceOf(URL);
  expect(check(redirect(page), "GET", "/auth/legacy-handoff/start", true)).toBeInstanceOf(URL);
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(
    check(
      redirect(productionOrigin + "/auth/legacy-handoff?sh=1"),
      "GET",
      "/auth/legacy-handoff/start",
      false,
    ),
  ).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
  const legacyPage = sm.origin + "/auth/legacy-handoff?sh=1";
  for (const [location, status] of [
    ["/studio/x", 302],
    [publicOrigin.origin + "/studio/x", 302],
    [sm.origin + "/studio/x", 302],
    [sm.service + "/auth/legacy-handoff?sh=1", 302],
    [legacyPage + "#x", 302],
    [sm.origin + "/auth/legacy-handoff/complete?code=1", 302],
    [legacyPage, 301],
    [legacyPage, 303],
    [legacyPage, 307],
  ] as const) {
    warn.mockClear();
    const response = new Response(null, { status, headers: { location } });
    expect([location, status, check(response, "GET", "/auth/legacy-handoff/start", false)]).toEqual(
      [location, status, false],
    );
    expect(warn).toHaveBeenCalledOnce();
  }
  expect(check(redirect(page), "POST", "/auth/legacy-handoff/start", false)).toBe(false);
  expect(
    check(new Response("refused", { status: 403 }), "GET", "/auth/legacy-handoff/start", false),
  ).toBe(true);
});

it("narrows the hand-off state cookie and keeps it off every other route", async () => {
  enable();
  const send = vi.fn<(request: Request) => Promise<Response>>(async () =>
    Response.json(
      { ok: true },
      {
        headers: [
          ["set-cookie", "om_legacy_handoff=wide; Domain=.open-design.ai; Path=/; Max-Age=120"],
          ["set-cookie", "om_session=s; Path=/studio"],
        ],
      },
    ),
  );
  using fixture = await productionFixture(flags, siteOptions(send));
  const start = handoff + "/start";
  const reply = await fixture.read(start, { ...headers(start), ...navigation });
  expect(reply.headers["set-cookie"]).toEqual([
    "om_session=s; Secure; HttpOnly; SameSite=Lax; Path=/studio",
    "om_legacy_handoff=wide; Max-Age=120; Secure; HttpOnly; SameSite=Lax; Path=" + handoff,
  ]);
  const write = { origin: studioOrigin, "sec-fetch-site": "same-origin" };
  for (const [path, method, extra] of [
    [studioGame.services.auth + "/me", "GET", {}],
    [studioGame.services.auth + "/logout", "POST", write],
    ["/studio/_api/site/motion-api/products", "POST", write],
    ["/studio/_api/site/cloud-api/games", "GET", {}],
  ] as const) {
    const other = await fixture.read(
      path,
      { ...headers(path), ...extra, cookie: state + "; om_session=g" },
      method,
    );
    expect([path, other.status]).toEqual([path, 200]);
    expect(send.mock.lastCall![0].headers.get("cookie")).toBe("om_session=g");
    expect(String(other.headers["set-cookie"] ?? "")).not.toContain("om_legacy_handoff");
  }
  const complete = handoff + "/complete";
  await fixture.read(complete, {
    ...headers(complete),
    ...navigation,
    cookie: state + "; " + state.replace("state.", "other.") + "; om_session=g",
  });
  expect(send.mock.lastCall![0].headers.get("cookie")).toBe("om_session=g");
});

it.each([studioGame, studioMotion])(
  "checks the captured $studio session before and after targeted logout",
  async (app) => {
    enable();
    let signedIn = true;
    let revoked = false;
    const upstream = app === studioGame ? services.service : services.motion;
    const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) => {
      if (request.url.endsWith("/auth/me"))
        return signedIn ? mountedService(request) : Response.json({ authenticated: false });
      signedIn = !revoked;
      return Response.json({ ok: true }, { headers: { "set-cookie": "om_session=; Max-Age=0" } });
    });
    using fixture = await productionFixture(flags, siteOptions(send));
    const path = app.services.auth + "/current/logout";
    const write = (owner: string, origin = studioOrigin) =>
      fixture.read(
        path,
        {
          ...headers(path),
          origin,
          "sec-fetch-site": "same-origin",
          cookie: "om_session=game; omm_session=motion",
          "x-expected-app-user-id": owner,
        },
        "POST",
      );
    expect((await write("a", "https://wrong.example")).status).toBe(403);
    expect((await write("")).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect((await write("b")).status).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await write("a")).status).toBe(503);
    revoked = true;
    const result = await write("a");
    expect(result.status).toBe(200);
    expect(result.headers["set-cookie"]).toBeUndefined();
    expect(send.mock.calls.slice(-3).map(([r]) => r.url)).toEqual(
      ["/auth/me", "/auth/logout", "/auth/me"].map((p) => upstream + p),
    );
    for (const [request] of send.mock.calls)
      expect(request.headers.get("cookie")).toBe(
        app === studioGame ? "om_session=game" : "omm_session=motion",
      );
    expect((await write("a")).status).toBe(200);
  },
);
