import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { expect, it, vi } from "vitest";
import session from "../../../registry/game-session.json" with { type: "json" };
import mount from "../../../registry/game-mount.json" with { type: "json" };
import { createGateway, type GatewayOptions } from "./app.ts";
import { readGameCloudflare } from "./env.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { fixedGame, GAME_TEST_SERVICE } from "./game-mount.ts";
import { gameOrigin } from "./game-session-request.ts";
import { testHost } from "./game-session-motion.ts";
import { initialPointer } from "./pointers/model.ts";
import { parseRegistry } from "./registry.ts";

const registry = parseRegistry(
  JSON.stringify({
    products: [
      { name: "motion", serviceUrl: session.motionService },
      { name: "game", serviceUrl: fixedGame },
    ],
    gameTestPartition: "game-mount-1214",
    appDelivery: ["game"],
    sharedSessionCookies: { motion: "om_session" },
  }),
);
const options: GatewayOptions = {
  registry,
  deployment: "test",
  shellDir: "unused",
  appStore: "unused",
  responseHeaderHosts: new Set([testHost]),
  appPointers: new Map([
    ["game", async () => initialPointer({ app: "game", environment: "test" })],
  ]),
};
const cookie = "om_session=motion-fixture; og_session=game-fixture; other=unrelated";
const access = {
  cookie,
  origin: gameOrigin,
  authorization: "irrelevant",
  "x-forwarded-host": "ignored.invalid",
};
function identity(local: string) {
  return {
    authenticated: true,
    authMode: "oidc",
    authMethod: "session_cookie",
    user: { id: local, appUserId: "common", email: local + "@invalid.example" },
    activeWorkspaceId: local,
    workspaces: [{ id: local, externalWorkspaceId: "shared" }],
  };
}

function fixture(
  reply: (request: Request) => Response | Promise<Response> = () => Response.json({ ok: true }),
  owner: unknown = identity("game"),
  upstreamTimeoutMs = 1000,
) {
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) => {
    if (request.url === session.motionService + "/auth/me")
      return Response.json(identity("motion"));
    if (request.url === fixedGame + "/auth/me") return Response.json(owner);
    return reply(request);
  });
  const app = createGateway({ ...options, fetch: send, upstreamTimeoutMs });
  return {
    app,
    send,
    request: (
      path: string,
      method = "GET",
      headers = access as Record<string, string>,
      body?: string,
    ) => app.request(gameOrigin + path, { method, headers, ...(body && { body }) }),
  };
}

it("enables OIDC only for the unsigned fixed Test pair and hides the internal service", async () => {
  for (const deployment of ["staging", "production"])
    expect(() => createGateway({ ...options, deployment })).toThrow(/fixed Test/u);
  expect(() =>
    createGateway({ ...options, gameSigning: { kid: "off", path: "", start: "", end: "" } }),
  ).toThrow(/fixed Test/u);
  expect(() =>
    createGateway({ ...options, registry: { ...registry, sharedSessionCookies: {} } }),
  ).toThrow(/fixed Test/u);
  const result = await fixture().request("/__od/registry");
  expect(await result.json()).toEqual({
    products: [{ name: "motion" }, { name: "game" }],
    gameTestOidc: true,
  });
});

const catalogue = "/cloud-api/games";
const feed = catalogue + "/external-feed";

it.each([fixedGame, GAME_TEST_SERVICE])(
  "only relays anonymous catalogue reads to %s",
  async (serviceUrl) => {
    const products = registry.products.map((product) =>
      product.serviceUrl === fixedGame ? { ...product, serviceUrl } : product,
    );
    const send = vi.fn<(req: Request) => Promise<Response>>(
      async (req: Request) =>
        new Response(req.method === "HEAD" ? null : "[]", {
          headers: { "Content-Type": "application/json", "Set-Cookie": "og_session=private" },
        }),
    );
    const app = createGateway({ ...options, registry: { ...registry, products }, fetch: send });
    const headers = {
      ...access,
      "cf-access-jwt-assertion": "private",
      "x-http-method-override": "POST",
    };
    for (const path of [catalogue, feed]) {
      for (const method of ["GET", "HEAD"]) {
        const result = await app.request(gameOrigin + path + "?limit=5&token=private", {
          method,
          headers,
        });
        expect(result.status).toBe(200);
        expect(await result.text()).toBe(method === "HEAD" ? "" : "[]");
        expect(result.headers.has("set-cookie")).toBe(false);
        expect(result.headers.get("cache-control")).toContain("no-store");
        expect(result.headers.get("x-frame-options")).toBe("DENY");
        const req = send.mock.calls.at(-1)![0];
        expect(req.url).toBe(serviceUrl + path + "?limit=5");
        expect(req.method).toBe(method);
        expect(req.redirect).toBe("manual");
        expect(Object.fromEntries(req.headers)).toEqual({
          accept: "application/json",
          host: testHost,
          "x-forwarded-host": testHost,
          "x-forwarded-proto": "https",
        });
      }
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
        expect((await app.request(gameOrigin + path, { method, headers })).status).toBe(404);
    }
    expect(send).toHaveBeenCalledTimes(4);
  },
);

it("keeps the fixed Test catalogue separate from private, preview and other cloud routes", async () => {
  const { request, app, send } = fixture();
  for (const path of [
    catalogue + "/",
    feed + "/more",
    catalogue + "/private",
    catalogue + "/a/preview-url",
    catalogue + "/random-trial",
    catalogue + "//external-feed",
    catalogue + "%2fexternal-feed",
    catalogue + "/%65xternal-feed",
    "/cloud-api/%2567ames",
    "/cloud-api/account/summary",
  ])
    expect((await request(path)).status).toBe(404);
  expect((await app.request("https://other.invalid" + catalogue)).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it.each(["login", "callback", "silent-complete", "me", "session", "logout"])(
  "maps Game auth %s without Motion credentials",
  async (name) => {
    const { request, send } = fixture();
    const query = name === "callback" ? "?state=one%2Btwo&code=fixture" : "";
    const response = await request(
      "/auth/game/" + name + query,
      name === "logout" ? "POST" : "GET",
    );
    expect(response.status).toBe(200);
    const game = send.mock.calls.find(
      ([input]) => input.url === fixedGame + "/auth/" + name + query,
    )![0];
    expect(game.url).toBe(fixedGame + "/auth/" + name + query);
    expect(game.headers.get("cookie")).toBe("om_session=game-fixture");
    expect(game.headers.has("authorization")).toBe(false);
    expect(response.headers.get("x-frame-options")).toBe(
      name === "silent-complete" ? "SAMEORIGIN" : "DENY",
    );
  },
);

it("isolates dynamic cookies and duplicates persistent state and expiry on both paths", async () => {
  const transaction = "oidc_silent_" + "f".repeat(16);
  const persistent = ["session", "oidc_intent", "sso_session", "sso_session_" + "a".repeat(32)];
  const temporary = ["oidc_tx", "auth_attr", transaction];
  const names = [...persistent, ...temporary];
  const headers = new Headers();
  for (const name of [...names, "unknown"])
    headers.append(
      "set-cookie",
      "om_" + name + "=; Path=/; Domain=invalid; Max-Age=0; SameSite=Lax",
    );
  const { request, send } = fixture(() => new Response(null, { headers }));
  const pairs = names.map((name) => name + "=synthetic");
  const response = await request("/auth/game/logout", "POST", {
    origin: gameOrigin,
    cookie: pairs.map((pair) => "og_" + pair).join("; "),
  });
  expect(send.mock.calls[0]![0].headers.get("cookie")).toBe(
    pairs.map((pair) => "om_" + pair).join("; "),
  );
  const scoped = response.headers.getSetCookie();
  expect(scoped).toHaveLength(persistent.length * 2 + temporary.length);
  for (const name of names) {
    const matching = scoped.filter((line) => line.startsWith("og_" + name + "="));
    expect(matching.map((line) => line.split("Path=")[1])).toEqual(
      persistent.includes(name) ? ["/auth/game", "/api/game"] : ["/auth/game"],
    );
    for (const line of matching) {
      expect(line).toContain("Max-Age=0; SameSite=Lax; Secure; HttpOnly");
      expect(line).not.toContain("Domain");
    }
  }
});

it("preserves the AMR redirect, scopes callback state and rewrites local recovery links", async () => {
  const idp = "https://vela-api.powerformer.net/api/auth/oauth2/authorize?state=fixture";
  const { request } = fixture((input) => {
    const url = new URL(input.url);
    if (url.search)
      return new Response('<a href="/auth/login?returnTo=%2F">Retry</a>', {
        status: 401,
        headers: { "content-type": "text/html" },
      });
    return new Response(null, {
      status: 302,
      headers: {
        location: url.pathname === "/auth/login" ? idp : "/auth/silent-complete?od_sso=miss",
        "set-cookie": "om_oidc_tx=synthetic; Path=/auth; Secure",
      },
    });
  });
  expect((await request("/auth/game/login")).headers.get("location")).toBe(idp);
  const response = await request("/auth/game/callback");
  expect(response.headers.get("location")).toBe("/auth/game/silent-complete?od_sso=miss");
  expect(response.headers.getSetCookie()).toEqual([
    "og_oidc_tx=synthetic; Secure; HttpOnly; Path=/auth/game",
  ]);
  expect(await (await request("/auth/game/callback?error=cancelled")).text()).toContain(
    'href="/auth/game/login?',
  );
  for (const value of [
    "//other.invalid",
    "/auth/login",
    "/studios/game/../motion",
    "/%2fother.invalid",
  ]) {
    expect((await request("/auth/game/login?returnTo=" + encodeURIComponent(value))).status).toBe(
      404,
    );
  }
  expect(
    (await fixture(() => Response.redirect("https://other.invalid")).request("/auth/game/callback"))
      .status,
  ).toBe(502);
});

it("does not send Game cookies to Motion or accept its attempts to write Game state", async () => {
  const { request, send } = fixture(
    () => new Response(null, { headers: { "set-cookie": "og_session=wrong; Path=/" } }),
  );
  const response = await request("/auth/callback");
  expect(response.headers.getSetCookie()).toEqual([]);
  const upstream = send.mock.calls[0]![0];
  expect(upstream.url).toBe(session.motionService + "/auth/callback");
  expect(upstream.headers.get("cookie")).toBe("om_session=motion-fixture; other=unrelated");
});

it.each([
  ["GET", "games"],
  ["GET", "games/g1"],
  ["GET", "games/g1/remix-state"],
  ["POST", "games/g1/remix-state"],
  ["PUT", "games/g1/tuning/draft"],
  ["GET", "agent-runtimes"],
  ["GET", "settings/agents"],
  ["GET", "super-agent/chats"],
  ["POST", "super-agent/chats/c1/turn"],
  ["POST", "super-agent/chats/c1/stop"],
] as const)("checks both owners before %s %s and preserves the request", async (method, path) => {
  const { request, send } = fixture();
  const data = method === "GET" ? undefined : '{"expectedRevision":"r1"}';
  const suffix = path + "?q=x%2By&key=1&key=2";
  const response = await request(
    "/api/game/" + suffix,
    method,
    { ...access, "content-type": "application/json" },
    data,
  );
  expect(response.status).toBe(200);
  expect(send.mock.calls.map(([input]) => input.url)).toEqual([
    fixedGame + "/auth/me",
    session.motionService + "/auth/me",
    fixedGame + "/cloud-api/" + suffix,
  ]);
  const motion = send.mock.calls[1]![0];
  const game = send.mock.calls[2]![0];
  expect(motion.headers.get("cookie")).toBe("om_session=motion-fixture");
  expect(game.headers.get("cookie")).toBe("om_session=game-fixture");
  expect(game.method).toBe(method);
  expect(Object.fromEntries(game.headers)).toMatchObject({
    origin: gameOrigin,
    host: testHost,
    "x-forwarded-host": testHost,
    "x-forwarded-proto": "https",
  });
  expect(await game.text()).toBe(data ?? "");
});

it.each([
  ["different", "shared", "account_mismatch"],
  ["different", "other", "account_mismatch"],
  ["common", "other", "workspace_mismatch"],
])(
  "classifies owner %s and workspace %s before dispatch",
  async (appUserId, externalWorkspaceId, code) => {
    const game = identity("game");
    const { request, send } = fixture(undefined, {
      ...game,
      user: { ...game.user, appUserId },
      workspaces: [{ id: "game", externalWorkspaceId }],
    });
    for (const path of [
      "/auth/game/me",
      "/api/game/games/g1",
      "/api/game/super-agent/chats/c1/events",
    ]) {
      const result = await request(path);
      expect(result.status).toBe(403);
      expect(await result.json()).toEqual({ code, error: code });
      expect(result.headers.get("cache-control")).toBe("private, no-store");
      expect(result.headers.getSetCookie()).toEqual([]);
    }
    expect(send).toHaveBeenCalledTimes(6);
  },
);

it("refuses incomplete identities before project or stream access", async () => {
  const normal = identity("motion");
  for (const owner of [
    { ...normal, user: { id: "motion" } },
    { ...normal, workspaces: [{ id: "motion" }] },
    { ...normal, workspaces: [...normal.workspaces, ...normal.workspaces] },
    { ...normal, activeWorkspaceId: "missing" },
  ]) {
    const { request, send } = fixture(undefined, owner);
    for (const path of ["games/g1", "super-agent/chats/c1/events"]) {
      const result = await request("/api/game/" + path);
      expect(result.status).toBe(403);
      expect(await result.json()).toEqual({ code: "FORBIDDEN", error: "FORBIDDEN" });
    }
    expect(send).toHaveBeenCalledTimes(4);
  }
});

it("rejects foreign writes, duplicate credentials, task endpoints and unknown methods", async () => {
  const { request, send } = fixture();
  expect(
    (await request("/api/game/games", "POST", { cookie, origin: "https://foreign.invalid" }))
      .status,
  ).toBe(403);
  expect(
    (await request("/api/game/games/g1", "GET", { cookie: cookie + "; og_session=duplicate" }))
      .status,
  ).toBe(400);
  expect(
    (await request("/api/game/games/g1", "GET", { cookie: "om_session=synthetic" })).status,
  ).toBe(401);
  expect((await request("/api/game/super-agent/tasks")).status).toBe(404);
  expect((await request("/api/game/settings/agents", "DELETE")).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it("forwards the first event before EOF and rechecks both owners on reconnect", async () => {
  const cancel = vi.fn<() => void>();
  const { request, send } = fixture(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: first\n\n"));
          },
          cancel,
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  );
  for (const id of ["one", "two"]) {
    const response = await request("/api/game/super-agent/chats/c1/events", "GET", {
      ...access,
      "last-event-id": id,
    });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: first\n\n");
    expect(send.mock.calls.at(-1)![0].headers.get("last-event-id")).toBe(id);
    await reader.cancel();
  }
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(6);
});

it("relays chat snapshots and heartbeats over HTTP and resumes with the last event id", async () => {
  const ids: (string | undefined)[] = [];
  let ping: () => void;
  const backend = createServer((req, res) => {
    ids.push(req.headersDistinct["last-event-id"]?.[0]);
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    res.write("id: " + ids.length + "\nevent: chat\ndata: {}\n\n");
    ping = () => {
      res.write(": ping\n\n");
    };
  });
  backend.listen(0, "127.0.0.1");
  try {
    await once(backend, "listening");
    const address = backend.address();
    if (!address || typeof address === "string") throw new Error("Missing chat listener");
    const { request, send } = fixture((input) =>
      fetchWithHost(
        new Request("http://127.0.0.1:" + address.port + new URL(input.url).pathname, {
          headers: input.headers,
          signal: input.signal,
        }),
      ),
    );
    let last = "";
    for (const id of ["1", "2"]) {
      const headers: Record<string, string> = { ...access, accept: "text/event-stream" };
      if (last) headers["last-event-id"] = last;
      const response = await request("/api/game/super-agent/chats/c1/events", "GET", headers);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      expect((await reader.read()).value).toBe("id: " + id + "\nevent: chat\ndata: {}\n\n");
      ping!();
      expect((await reader.read()).value).toBe(": ping\n\n");
      await reader.cancel();
      last = id;
    }
    expect(ids).toEqual([undefined, "1"]);
    expect(send).toHaveBeenCalledTimes(6);
  } finally {
    backend.closeAllConnections();
    backend.close();
  }
});

it("ignores lane cookies and refuses to substitute them for either signed-in owner", async () => {
  const lane = "omm_session=lane; omm_sso_session=lane-sso";
  const { request, send } = fixture();
  for (const value of ["og_session=g", "om_session=m"]) {
    expect((await request("/auth/game/me", "GET", { cookie: value + "; " + lane })).status).toBe(
      401,
    );
  }
  expect(send).not.toHaveBeenCalled();
  const result = await request("/auth/game/me", "GET", { cookie: cookie + "; " + lane });
  expect(result.status).toBe(200);
  expect(send.mock.calls.map(([r]) => r.headers.get("cookie"))).toEqual([
    "om_session=game-fixture",
    "om_session=motion-fixture",
  ]);
});

it("routes project preview URLs to Game on the isolated fixed preview host", async () => {
  const path = "/games/g1/play/~t/synthetic/index.html?rev=1";
  const { request } = fixture(() =>
    Response.json({ url: mount.fixedPreviewOrigin + "/motion-api" + path }),
  );
  expect(await (await request("/api/game/games/g1/preview-url")).json()).toEqual({
    url: mount.fixedPreviewOrigin + "/cloud-api" + path,
  });
});

it("opens, saves and reopens a project through the cookies issued by the callback", async () => {
  const project = "/api/game/games/g1/remix-state";
  const home = "/studios/game/editor/g1?view=edit";
  let revision = "r1";
  const send = vi.fn<(request: Request) => Promise<Response>>(async (input) => {
    if (input.url === fixedGame + "/auth/callback") {
      const headers = new Headers({ location: home });
      headers.append("set-cookie", "om_session=game-fixture; Path=/; HttpOnly; Secure");
      headers.append("set-cookie", "om_oidc_tx=; Max-Age=0; Path=/auth");
      return new Response(null, { status: 302, headers });
    }
    if (input.url === session.motionService + "/auth/me") return Response.json(identity("m"));
    if (input.headers.get("cookie") !== "om_session=game-fixture")
      return new Response(null, { status: 401 });
    if (input.url === fixedGame + "/auth/me") return Response.json(identity("g"));
    if (input.url !== fixedGame + "/cloud-api/games/g1/remix-state")
      return new Response(null, { status: 404 });
    if (
      input.method === "POST" &&
      (await input.text()) === JSON.stringify({ expectedRevision: revision })
    )
      revision = "r2";
    return Response.json({ revision });
  });
  const app = createGateway({ ...options, fetch: send });
  const callback = await app.request(gameOrigin + "/auth/game/callback");
  expect(callback.headers.get("location")).toBe(home);
  const pair = callback.headers
    .getSetCookie()
    .find((line) => line.includes("Path=/api/game"))
    ?.split(";")[0];
  const headers = {
    cookie: "om_session=motion-fixture; " + pair,
    origin: gameOrigin,
    "content-type": "application/json",
  };
  const read = async () => (await app.request(gameOrigin + project, { headers })).json();
  expect(await read()).toEqual({ revision: "r1" });
  const write = await app.request(gameOrigin + project, {
    headers,
    method: "POST",
    body: JSON.stringify({ expectedRevision: "r1" }),
  });
  expect(write.status).toBe(200);
  expect(await read()).toEqual({ revision: "r2" });
});

const privatePath = "/api/game/games/g1/files";
const sessionPath = "/auth/game/session";

it("withholds session data and renewal until both owners match", async () => {
  const { request, send } = fixture(
    () => Response.json({ renewed: true }, { headers: { "set-cookie": "om_session=fixture" } }),
    { ...identity("game"), user: { appUserId: "another" } },
  );
  const missing = await request(sessionPath, "GET", { cookie: "og_session=fixture" });
  expect(missing.status).toBe(401);
  expect(send).not.toHaveBeenCalled();
  const mismatch = await request(sessionPath);
  expect(mismatch.status).toBe(403);
  expect(mismatch.headers.getSetCookie()).toEqual([]);
  expect(send.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual(["/auth/me", "/auth/me"]);
  expect(await (await fixture().request(sessionPath)).json()).toEqual({ ok: true });
});

it("accepts dynamic SSO sessions while checking both identities", async () => {
  const { request, send } = fixture();
  const suffix = "sso_session_" + "a".repeat(32) + "=fixture";
  const response = await request("/auth/game/me", "GET", {
    cookie: "om_" + suffix + "; og_" + suffix,
  });
  expect(response.status).toBe(200);
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([
  ["om_session=fixture; og_oidc_intent=1"],
  ["om_oidc_intent=1; og_session=fixture"],
  ["om_session=fixture; og_session="],
])("requires actual session credentials (case %#)", async (value) => {
  const { request, send } = fixture();
  expect((await request("/auth/game/me", "GET", { cookie: value })).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ["expired", () => Response.json({ authenticated: false }), 401, "UNAUTHORIZED"],
  ["missing flag", () => Response.json({}), 503, "AUTH_UNAVAILABLE"],
  ["invalid flag", () => Response.json({ authenticated: 1 }), 503, "AUTH_UNAVAILABLE"],
  ["nonobject", () => Response.json(null), 503, "AUTH_UNAVAILABLE"],
  [
    "oversize",
    () => Response.json({ ...identity("game"), extra: "x".repeat(65536) }),
    503,
    "AUTH_UNAVAILABLE",
  ],
  [
    "broken JSON",
    () => new Response("{", { headers: { "content-type": "application/json" } }),
    503,
    "AUTH_UNAVAILABLE",
  ],
  ["wrong media", () => new Response("unavailable"), 503, "AUTH_UNAVAILABLE"],
  ["unsigned", () => new Response(null, { status: 401 }), 401, "UNAUTHORIZED"],
  ["denied", () => new Response(null, { status: 403 }), 403, "FORBIDDEN"],
  ["offline", () => new Response(null, { status: 503 }), 503, "AUTH_UNAVAILABLE"],
  ["missing fields", () => Response.json({ authenticated: true }), 403, "FORBIDDEN"],
] as const)(
  "classifies %s identity replies before any read",
  async (_label, reply, status, code) => {
    for (const service of [fixedGame, session.motionService]) {
      const { request, send } = fixture();
      send.mockImplementation(async (input) =>
        input.url === service + "/auth/me" ? reply() : Response.json(identity("other")),
      );
      const result = await request(privatePath);
      expect(result.status).toBe(status);
      expect(await result.json()).toEqual({ code, error: code });
      expect(send).toHaveBeenCalledTimes(2);
    }
  },
);

function stalled(input: Request) {
  return new Promise<Response>((_resolve, reject) => {
    input.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

it("cancels the sibling identity read on transport failure", async () => {
  const { request, send } = fixture();
  send.mockRejectedValueOnce(new Error("unavailable")).mockImplementationOnce(stalled);
  const result = await request("/auth/game/me");
  expect(send.mock.calls[1]![0].signal.aborted).toBe(true);
  expect(result.status).toBe(503);
});

it.each([privatePath, "/auth/game/me", sessionPath, "/api/game/games"])(
  "rejects foreign reads on %s",
  async (path) => {
    const { request, send } = fixture();
    for (const extra of [
      { origin: mount.fixedPreviewOrigin },
      { "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "cross-site" },
    ]) {
      expect((await request(path, "GET", { ...access, ...extra })).status).toBe(403);
    }
    expect(send).not.toHaveBeenCalled();
  },
);

it("rejects same-site writes and permits identity-provider navigations", async () => {
  const { request, send } = fixture();
  const headers = { ...access, "sec-fetch-site": "same-site" };
  expect((await request("/api/game/games", "POST", headers)).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
  expect((await request("/auth/game/callback", "GET", headers)).status).toBe(200);
});

it.each([privatePath, sessionPath])("strips upstream CORS policy on %s", async (path) => {
  const { request } = fixture(() =>
    Response.json(
      {},
      {
        headers: {
          "access-control-allow-origin": mount.fixedPreviewOrigin,
          "access-control-allow-credentials": "true",
          "access-control-expose-headers": "*",
          "set-cookie": "om_session=fixture",
        },
      },
    ),
  );
  const result = await request(path);
  expect(result.status).toBe(200);
  expect([...result.headers.keys()].filter((key) => key.startsWith("access-control-"))).toEqual([]);
  expect(result.headers.getSetCookie()).toHaveLength(path === privatePath ? 0 : 2);
});

it.each([
  "text/html",
  "image/svg+xml",
  "application/xhtml+xml",
  "text/xml",
  "application/xml",
  "text/event-stream",
])("blocks %s on file responses", async (type) => {
  const { request } = fixture(
    () => new Response("document", { headers: { "content-type": type } }),
  );
  expect((await request(privatePath)).status).toBe(502);
});

it("only streams chat events, even when the project is named events", async () => {
  const { request } = fixture(
    () => new Response("data", { headers: { "content-type": "text/event-stream" } }),
  );
  expect((await request("/api/game/games/events")).status).toBe(502);
});

it("blocks redirects and unrelated preview destinations", async () => {
  const redirect = fixture(() => Response.redirect(gameOrigin));
  expect((await redirect.request(privatePath)).status).toBe(502);
  const path = "/cloud-api/games/g1/play/index.html";
  for (const url of [
    gameOrigin + path,
    mount.fixedPreviewOrigin.replace("://", "://fixture@") + path,
    mount.fixedPreviewOrigin + path.replace("g1", "g2"),
  ]) {
    const { request } = fixture(() => Response.json({ url }));
    expect((await request("/api/game/games/g1/preview-url")).status).toBe(502);
  }
});

it.each(["login", "callback", "silent-complete", "logout"])(
  "ignores unrelated Motion state on %s",
  async (name) => {
    const { request, send } = fixture();
    const result = await request("/auth/game/" + name, name === "logout" ? "POST" : "GET", {
      ...access,
      cookie: cookie + "; om_oidc_intent=a; om_oidc_intent=b; om_session=duplicate",
    });
    expect(result.status).toBe(200);
    expect(send.mock.calls[0]![0].headers.get("cookie")).toBe("om_session=game-fixture");
  },
);

it("rejects ambiguous Game credentials, unsupported headers and popup flows", async () => {
  const { request, send } = fixture();
  for (const headers of [
    { cookie: "og_session=a b" },
    { cookie: "og_session=a,b" },
    { "x-od-game-assertion": "fixture" },
    { "content-encoding": "gzip" },
  ]) {
    expect((await request(privatePath, "GET", { ...access, ...headers })).status).toBe(400);
  }
  expect((await request("/auth/game/login?popup=1")).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it.each(["healthz", "games", "games/external-feed", "agent-runtimes"])(
  "keeps anonymous %s reads credential-free",
  async (path) => {
    const { request, send } = fixture();
    for (const value of ["", "om_session=fixture", "og_session=fixture"]) {
      send.mockClear();
      const result = await request("/api/game/" + path, "GET", { cookie: value });
      const allowed = !value || path === "healthz";
      expect(result.status).toBe(allowed ? 200 : 401);
      expect(send.mock.calls.map(([input]) => input.headers.has("cookie"))).toEqual(
        allowed ? [false] : [],
      );
    }
  },
);

it("ends the header deadline before streaming but times out stalled headers", async () => {
  vi.useFakeTimers();
  try {
    const events = "/api/game/super-agent/chats/c1/events";
    const live = fixture(
      () =>
        new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } }),
      identity("game"),
      10,
    );
    const response = await live.request(events);
    expect(response.status).toBe(200);
    await vi.advanceTimersByTimeAsync(50);
    expect(live.send.mock.calls.at(-1)![0].signal.aborted).toBe(false);
    await response.body?.cancel();
    const pending = fixture(stalled, identity("game"), 10).request(events);
    await vi.advanceTimersByTimeAsync(50);
    expect((await pending).status).toBe(504);
  } finally {
    vi.useRealTimers();
  }
});

it("validates ingress and distinct header fields on a Node IncomingMessage", async () => {
  vi.stubEnv("OD_GAME_MOUNT_CLOUDFLARE_CIDRS", "192.0.2.0/24");
  const { send } = fixture();
  const app = createGateway({ ...options, fetch: send, gameCloudflare: readGameCloudflare() });
  vi.unstubAllEnvs();
  let peer = "192.0.2.1";
  const handle = getRequestListener(app.fetch, { overrideGlobalObjects: false });
  const server = createServer((req, res) => {
    Object.defineProperty(req.socket, "remoteAddress", { value: peer, configurable: true });
    return handle(req, res);
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test listener");
    const read = (extra: string[] = [], path = privatePath) =>
      new Promise<number | undefined>((resolve, reject) => {
        const headers = [
          "Host",
          testHost,
          "X-Forwarded-Proto",
          "https",
          "Sec-Fetch-Site",
          "same-origin",
          "Cookie",
          cookie,
          ...extra,
        ];
        const req = httpRequest(
          { host: "127.0.0.1", port: address.port, path, headers, agent: false },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on("error", reject);
        req.end();
      });
    expect(await read()).toBe(403);
    expect(await read([], catalogue)).toBe(403);
    peer = "10.10.1.10";
    for (const path of ["/other/.." + catalogue, catalogue + "/%2e%2e/games", feed + "/."])
      expect(await read([], path)).toBe(404);
    expect(await read(["Host", testHost])).toBe(403);
    expect(await read(["Sec-Fetch-Site", "same-origin"])).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect(await read([], feed)).toBe(200);
    expect(send.mock.calls.at(-1)![0].url).toBe(fixedGame + feed);
    expect(await read()).toBe(200);
    const country = ["CF-IPCountry", "CN", "X-Vercel-IP-Country", "US"];
    const config = "/api/game/games/runtime-config";
    expect(await read(country, config)).toBe(200);
    expect(send.mock.calls.at(-1)![0].headers.has("cf-ipcountry")).toBe(false);
    const edge = ["X-Forwarded-For", "198.51.100.2, 192.0.2.2"];
    expect(await read([...country, ...edge], config)).toBe(200);
    const forwarded = send.mock.calls.at(-1)![0].headers;
    expect(forwarded.get("cf-ipcountry")).toBe("CN");
    expect(forwarded.has("x-vercel-ip-country")).toBe(false);
    for (const extra of [
      [...country, ...country, ...edge],
      [...country, "X-Forwarded-For", "192.0.2.2, 198.51.100.2"],
      ["CF-IPCountry", "INVALID", ...edge],
    ]) {
      expect(await read(extra, config)).toBe(200);
      expect(send.mock.calls.at(-1)![0].headers.has("cf-ipcountry")).toBe(false);
    }
    expect(await read([...country, ...edge])).toBe(200);
    expect(send.mock.calls.at(-1)![0].headers.has("cf-ipcountry")).toBe(false);
    for (const prefix of ["../", "%2e%2e/", "other/../locales/"]) {
      expect(await read([], localeRoot + prefix + digest + ".json")).toBe(404);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it.each([
  [401, "UNAUTHORIZED"],
  [403, "FORBIDDEN"],
  [404, "NOT_FOUND"],
  [429, "RATE_LIMITED"],
] as const)(
  "normalizes plain and empty upstream %i errors without exposing the original text",
  async (status, code) => {
    for (const body of ["upstream details", null, new Uint8Array()]) {
      const { request } = fixture(() => new Response(body, { status }));
      const response = await request(privatePath);
      expect(response.status).toBe(status);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ code, error: code });
    }
  },
);

it("preserves JSON application errors and rejects untyped data and active documents", async () => {
  const detail = { code: "CUSTOM", error: "missing file" };
  const json = fixture(() => Response.json(detail, { status: 404 }));
  expect(await (await json.request(privatePath)).json()).toEqual(detail);
  for (const type of ["", "application/javascript", "text/html", "image/svg+xml", "text/xml"]) {
    const { request } = fixture(
      () =>
        new Response(new Uint8Array([1]), {
          status: 404,
          headers: type ? { "content-type": type } : {},
        }),
    );
    expect((await request(privatePath)).status).toBe(502);
  }
});

it.each(["%2F", "%5c", "%2E", "sub/%2e%2e"])(
  "rejects encoded preview path components (%s) before normalization",
  async (segment) => {
    const url = mount.fixedPreviewOrigin + "/motion-api/games/g1/play/" + segment + "/index.html";
    const { request } = fixture(() => Response.json({ url }));
    expect((await request("/api/game/games/g1/preview-url")).status).toBe(502);
  },
);

it("preserves encoded data in the preview query", async () => {
  const url = mount.fixedPreviewOrigin + "/cloud-api/games/g1/play/index.html?file=a%2Fb%2Ejs";
  const { request } = fixture(() => Response.json({ url }));
  expect(await (await request("/api/game/games/g1/preview-url")).json()).toEqual({ url });
});

it.each([
  ["PATCH", "super-agent/chats/c1"],
  ["DELETE", "super-agent/chats/c1"],
  ["GET", "super-agent/preferences"],
  ["PATCH", "super-agent/preferences"],
  ["GET", "super-agent/resources?kind=model"],
  ["POST", "super-agent/chats/c1/approve"],
  ["POST", "super-agent/chats/c1/compact"],
  ["POST", "super-agent/chats/c1/model"],
  ["POST", "super-agent/chats/c1/queue"],
  ["PATCH", "super-agent/chats/c1/queue/q1"],
  ["DELETE", "super-agent/chats/c1/queue/q1"],
  ["POST", "super-agent/chats/c1/queue/q1/send"],
  ["POST", "super-agent/chats/c1/annotations"],
  ["POST", "super-agent/preview-annotations/p1"],
  ["POST", "super-agent/chats/c1/preview-snapshot"],
  ["POST", "super-agent/feedback"],
  ["POST", "super-agent/external-tasks/game/g1/dismiss"],
  ["GET", "super-agent/files?chatId=c1"],
  ["GET", "super-agent/file-content?path=a%2Fb"],
  ["GET", "super-agent/uploads/u1?format=json"],
  ["POST", "agent-runtimes/bridge/b1/inspect/a1"],
  ["POST", "games/model-preview-ticket"],
  ["POST", "games/g1/trailer"],
  ["POST", "games/g1/mechanic-verify"],
  ["GET", "games/g1/compliance-audit"],
  ["GET", "publish/wechat/state/g1"],
  ["POST", "publish/wechat/state/g1/appid"],
  ["POST", "publish/wechat/state/g1/confirm"],
  ["POST", "publish/wechat/state/g1/confirm-upload"],
  ["POST", "publish/wechat/state/g1/ip-check"],
  ["POST", "publish/wechat/state/g1/preview"],
  ["POST", "publish/wechat/state/g1/upload"],
  ["GET", "publish/wechat/credentials"],
  ["PUT", "publish/wechat/credentials"],
  ["PUT", "games/community-feed/p1/like"],
  ["PUT", "games/community-feed/p1/reactions"],
  ["PUT", "games/community-follows"],
  ["GET", "model-catalog/search?q=tree"],
  ["POST", "model-catalog/open"],
  ["POST", "model-catalog/acquire"],
  ["POST", "model-catalog/import"],
  ["GET", "games/g1/export?report=1&revision=r1"],
] as const)("routes owner-scoped %s %s through the Game bridge", async (method, path) => {
  const { request, send } = fixture();
  expect((await request("/api/game/" + path, method, { origin: gameOrigin })).status).toBe(401);
  expect((await request("/api/game/" + path, method)).status).toBe(200);
  expect(send.mock.calls[2]![0].url).toBe(fixedGame + "/cloud-api/" + path);
});

it.each([
  "models",
  "models/catalog",
  "models/status",
  "template-catalog",
  "brand-kits/catalog",
  "brand-kits/k1",
])("keeps %s on Game even with the media prefix", async (path) => {
  const { request, send } = fixture();
  expect((await request("/api/game/" + path)).status).toBe(200);
  expect(send.mock.calls[2]![0].url).toBe(fixedGame + "/motion-api/" + path);
});

it.each([
  "runtime-config",
  "market-trends",
  "trend-board",
  "community-feed",
  "search",
  "interactions",
])("allows anonymous discovery for %s without mixing sessions", async (path) => {
  const { request, send } = fixture();
  const url = "/api/game/games/" + path;
  expect((await request(url, "GET", { cookie: "og_session=alone" })).status).toBe(401);
  expect(
    (await request(url, "GET", { "cf-ipcountry": "CN", "x-vercel-ip-country": "CN" })).status,
  ).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
  const { headers } = send.mock.calls[0]![0];
  for (const name of ["cookie", "cf-ipcountry", "x-vercel-ip-country"])
    expect(headers.has(name)).toBe(false);
});

const jsonHeaders = { ...access, "content-type": "application/json" };
it("bounds anonymous trial selection and keeps project writes private", async () => {
  const { request, send } = fixture();
  const headers = { origin: gameOrigin, "content-type": "application/json" };
  const path = "/api/game/games/random-trial";
  expect((await request(path, "POST", headers, "[]")).status).toBe(400);
  expect(
    (await request(path, "POST", headers, JSON.stringify({ seed: "a".repeat(65536) }))).status,
  ).toBe(400);
  expect((await request("/api/game/games", "POST", headers, "{}")).status).toBe(401);
  expect((await request(path, "POST", headers, '{"limit":2}')).status).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0].headers.has("cookie")).toBe(false);
});

it("only dispatches the mounted asset tool and its supported GUI actions", async () => {
  const { request, send } = fixture();
  const path = "/api/game/phase1/call";
  const call = (action: string, name = mount.assetTool, channel = "gui") =>
    request(
      path,
      "POST",
      jsonHeaders,
      JSON.stringify({ name, channel, arguments: { action }, extra: "ignored" }),
    );
  expect((await call("list", "other")).status).toBe(403);
  expect((await call("generate", mount.assetTool, "agent")).status).toBe(403);
  expect((await call("web_publish")).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(6);
  for (const action of ["list", "get", "generate", "status", "retry_save", "cancel"]) {
    expect((await call(action)).status).toBe(200);
    const input = send.mock.calls.at(-1)![0];
    expect(input.url).toBe(fixedGame + "/motion-api/phase1/call");
    expect(await input.json()).toEqual({
      name: mount.assetTool,
      channel: "gui",
      arguments: { action },
    });
  }
});

it.each([
  ["GET", "games/g1/play/index.html"],
  ["GET", "super-agent/uploads/u1?format=raw"],
  ["GET", "super-agent/uploads/u1?format=json&download=1"],
  ["GET", "super-agent/file-content?raw=0&raw=1"],
  ["GET", "games/g1/export?report=1&report=0"],
  ["GET", "games/g1/export"],
  ["GET", "games/g1/export?format=zip&revision=r1"],
  ["GET", "games/g1/export?report=0"],
  ["POST", "games/g1/export?report=1"],
  ["POST", "games/g1/update-meta"],
  ["POST", "games/g1/tuning/draft"],
  ["POST", "games/g1/tuning/presets"],
  ["GET", "assets/a/versions/v/file"],
  ["GET", "exports/e/file"],
  ["GET", "model-catalog/kit-preview/a/b.png"],
  ["POST", "super-agent/chats/c1/browser/a/input"],
  ["PATCH", "super-agent/chats/a%2Fb"],
  ["POST", "super-agent/chats/c1/events"],
  ["POST", "models/generate"],
  ["DELETE", "publish/wechat/credentials"],
  ["POST", "publish/wechat/credentials"],
  ["GET", "publish/wechat/credentials/app1"],
  ["POST", "publish/wechat/state/g1/release"],
  ["POST", "super-agent/external-tasks/motion/p1/dismiss"],
  ["PUT", "web-publish/game/g1"],
  ["DELETE", "games/community-feed/p1/like"],
] as const)("declines raw and unknown operations %s %s", async (method, path) => {
  const { request, send } = fixture();
  expect((await request("/api/game/" + path, method)).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it.each(["GET", "POST", "DELETE"])(
  "keeps %s sharing on the Game service for historical chat artifacts",
  async (method) => {
    const { request, send } = fixture();
    expect((await request("/api/game/web-publish/other/g1", method)).status).toBe(404);
    for (const [kind, prefix] of [
      ["game", "/motion-api"],
      ["motion", "/cloud-api"],
      ["design", "/cloud-api"],
    ] as const) {
      const path = "/web-publish/" + kind + "/g1";
      expect((await request("/api/game" + path, method, { origin: gameOrigin })).status).toBe(401);
      const body = method === "GET" ? undefined : '{"revision":"r1"}';
      expect((await request("/api/game" + path, method, jsonHeaders, body)).status).toBe(200);
      const upstream = send.mock.calls.at(-1)![0];
      expect(upstream.url).toBe(fixedGame + prefix + path);
      expect(upstream.headers.get("cookie")).toBe("om_session=game-fixture");
      expect(upstream.method).toBe(method);
      expect(await upstream.text()).toBe(body ?? "");
    }
  },
);

it("rejects foreign and mismatched WeChat writes before dispatch", async () => {
  const { request, send } = fixture(undefined, {
    ...identity("game"),
    user: { appUserId: "other" },
  });
  for (const [method, path] of [
    ["PUT", "credentials"],
    ["POST", "state/g1/upload"],
  ] as const) {
    const target = "/api/game/publish/wechat/" + path;
    expect(
      (await request(target, method, { ...jsonHeaders, origin: mount.fixedPreviewOrigin }, "{}"))
        .status,
    ).toBe(403);
    expect((await request(target, method, jsonHeaders, "{}")).status).toBe(403);
  }
  expect(send).toHaveBeenCalledTimes(4);
  expect(send.mock.calls.every(([input]) => input.url.endsWith("/auth/me"))).toBe(true);
});

it("counts guest plays without granting reaction or favorite writes", async () => {
  const { request, send } = fixture();
  for (const action of ["favorite", "reaction", "play"]) {
    const res = await request("/api/game/games/g1/" + action, "POST", { origin: gameOrigin });
    expect(res.status).toBe(action === "play" ? 200 : 401);
  }
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0].headers.has("cookie")).toBe(false);
});

it("limits guest previews to isolated public templates and checks publication pins", async () => {
  const path = "/api/game/games/t1/preview-url";
  const pin = mount.publication;
  const query = "?kind=template&templatePublicationId=" + pin;
  const url = mount.fixedPreviewOrigin + "/motion-api/games/t1/play/~t/token/index.html" + query;
  const preview = { url, revision: pin, kind: "template", isolated: true };
  const { request, send } = fixture(() => Response.json(preview));
  for (const invalid of [
    "",
    "?kind=project",
    "?kind=template&kind=project",
    query + "&templatePublicationId=other",
    "?kind=template&templatePublicationId=bad",
  ]) {
    expect((await request(path + invalid, "GET", {})).status).toBe(401);
  }
  expect(send).not.toHaveBeenCalled();
  expect((await request(path + query, "GET", {})).status).toBe(200);
  expect((await request("/api/game/games/t1/card", "GET", {})).status).toBe(200);
  expect(send.mock.calls.every(([r]) => !r.headers.has("cookie"))).toBe(true);
  for (const change of [
    { kind: "project" },
    { isolated: false },
    { revision: "other" },
    { url: url.split("?")[0] },
  ]) {
    const invalid = fixture(() => Response.json({ ...preview, ...change }));
    expect((await invalid.request(path + query, "GET", {})).status).toBe(502);
  }
});

const localeRoot = "/api/game/games/locales/";
const digest = "ab12".repeat(16);
const dictionary = localeRoot + digest + ".json";

it.each(["GET", "HEAD"])(
  "serves immutable Game dictionaries anonymously with %s",
  async (method) => {
    const policy = "public, max-age=31536000, immutable";
    const text = '{ "hello": "你好" }';
    const { request, send } = fixture(
      () =>
        new Response(method === "GET" ? text : null, {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": policy,
            "set-cookie": "om_session=unused",
          },
        }),
    );
    for (const headers of [{}, access, { cookie: "og_session=alone" }]) {
      const response = await request(dictionary, method, headers);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe(policy);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(await response.text()).toBe(method === "GET" ? text : "");
      const upstream = send.mock.calls.at(-1)![0];
      expect(upstream.method).toBe(method);
      expect(upstream.url).toBe(fixedGame + "/cloud-api/games/locales/" + digest + ".json");
      for (const key of ["cookie", "authorization", "x-od-game-assertion"])
        expect(upstream.headers.has(key)).toBe(false);
    }
    expect(send).toHaveBeenCalledTimes(3);
  },
);

it("keeps invalid dictionary paths, missing hashes and writes out of shared caches", async () => {
  const { request, send } = fixture(() => new Response(null, { status: 404 }));
  for (const name of [
    digest.toUpperCase(),
    digest.slice(1),
    digest + "0",
    "g" + digest.slice(1),
    "%2e%2e%2f" + digest,
    "other/" + digest,
  ]) {
    expect((await request(localeRoot + name + ".json")).status).toBe(404);
  }
  for (const path of [
    dictionary + "?raw=1",
    dictionary + ".gz",
    localeRoot + "manifest.json",
    localeRoot + "card",
  ])
    expect((await request(path)).status).toBe(404);
  for (const method of ["POST", "PATCH", "DELETE", "PUT"])
    expect((await request(dictionary, method)).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
  const missing = await request(dictionary);
  expect(missing.status).toBe(404);
  expect(missing.headers.get("cache-control")).toContain("no-store");
});

it("passes model details and scoped download references as private JSON only", async () => {
  const downloadUrl = "https://object.invalid/model?signature=fixture";
  const frameUrl = "https://models.invalid/model-preview/v1/index.html";
  const models = [{ modelId: "example", modality: "image", dimensions: [1024] }];
  for (const [path, method, payload] of [
    ["models/catalog?refresh=1", "GET", { models }],
    ["games/model-preview-ticket", "POST", { frameUrl, downloadUrl }],
    [
      "games/g1/export?report=1&revision=r1&format=zip&bundle=es2017&ctaText=Play%20now",
      "GET",
      { downloadUrl, downloadProof: "fixture" },
    ],
  ] as const) {
    const route = "/api/game/" + path;
    const { request, send } = fixture(() =>
      Response.json(payload, { headers: { "cache-control": "public" } }),
    );
    expect((await request(route, method, { origin: gameOrigin })).status).toBe(401);
    const result = await request(route, method, jsonHeaders);
    expect(await result.json()).toEqual(payload);
    expect(send.mock.calls.at(-1)![0].url.endsWith("/" + path)).toBe(true);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(send).toHaveBeenCalledTimes(3);
    const binary = fixture(
      () =>
        new Response(new Uint8Array([1]), {
          headers: { "content-type": "application/octet-stream" },
        }),
    );
    expect((await binary.request(route, method, jsonHeaders)).status).toBe(502);
  }
});

const uploads = "/api/game/super-agent/uploads";
const uploadId = "12345678-1234-4321-a123-123456789abc";
const ticketPath = uploads + "/tickets";
const confirmPath = uploads + "/" + uploadId + "/confirm";

it("checks both owners at signing and confirmation without relaying the file", async () => {
  const ticket = { uploadId, uploadUrl: "https://storage.invalid/staged" };
  const metadata = {
    name: "雪.png",
    relativePath: "images/雪.png",
    chatId: uploadId,
    mimeType: "image/png",
    sizeBytes: 52428800,
  };
  const { request, send } = fixture(async (input) => {
    expect(input.method).toBe("POST");
    expect(input.headers.get("cookie")).toBe("om_session=game-fixture");
    for (const name of ["x-file-name", "x-file-path", "x-super-agent-chat-id"])
      expect(input.headers.has(name)).toBe(false);
    if (input.url === fixedGame + "/cloud-api/super-agent/uploads/tickets") {
      return Response.json(ticket, { status: 201 });
    }
    expect(input.url).toBe(fixedGame + "/cloud-api/super-agent/uploads/" + uploadId + "/confirm");
    expect(input.body).toBeNull();
    return Response.json({ attachment: { id: "saved" } });
  });
  const headers = {
    ...access,
    "content-type": "application/json",
    "x-file-name": "ignored",
    "x-file-path": "ignored",
    "x-super-agent-chat-id": "ignored",
  };
  const signed = await request(ticketPath, "POST", headers, JSON.stringify(metadata));
  expect(await send.mock.calls[2]![0].json()).toEqual(metadata);
  expect(signed.status).toBe(201);
  expect(signed.headers.get("cache-control")).toBe("private, no-store");
  expect(await signed.json()).toEqual(ticket);
  expect(await (await request(confirmPath, "POST")).json()).toEqual({
    attachment: { id: "saved" },
  });
  expect(send).toHaveBeenCalledTimes(6);
});

it.each([
  [ticketPath, 413],
  [confirmPath, 404],
  [ticketPath, 429],
] as const)("preserves %s errors (%i) and stops on account changes", async (path, status) => {
  const rejected = fixture(() => Response.json({ error: "rejected" }, { status }));
  const result = await rejected.request(path, "POST");
  expect(result.status).toBe(status);
  expect(await result.json()).toEqual({ error: "rejected" });
  const changed = fixture(undefined, { ...identity("game"), user: { appUserId: "other" } });
  expect((await changed.request(path, "POST")).status).toBe(403);
  expect(changed.send).toHaveBeenCalledTimes(2);
});

it("rejects raw uploads, downloads, malformed tickets and foreign confirmations", async () => {
  const { request, send } = fixture();
  for (const path of [
    uploads,
    uploads + "/bad/confirm",
    uploads + "/" + uploadId + "/parts",
    uploads + "/" + uploadId,
  ]) {
    expect((await request(path, "POST")).status).toBe(404);
  }
  for (const path of [ticketPath, confirmPath]) {
    for (const method of ["GET", "PUT", "DELETE"])
      expect((await request(path, method)).status).toBe(404);
    expect(
      (await request(path, "POST", { ...access, origin: mount.fixedPreviewOrigin })).status,
    ).toBe(403);
  }
  expect(send).not.toHaveBeenCalled();
});

it("cancels the ticket request when the client disconnects", async () => {
  const { app, send } = fixture(stalled);
  const client = new AbortController();
  const pending = app.request(gameOrigin + ticketPath, {
    method: "POST",
    headers: access,
    signal: client.signal,
  });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  client.abort();
  expect((await pending).status).toBe(502);
  expect(send.mock.calls[2]![0].signal.aborted).toBe(true);
});

it("relays mounted files on fixed Test with its paired owner check and the Game cookie alone", async () => {
  const { request, send } = fixture(
    () => new Response("file", { headers: { "content-type": "image/webp" } }),
  );
  const id = "ebefbc63-f55e-4d9f-95b7-202570c11aef";
  const asset = `/api/game/assets/${id}/versions/${id}/file`;
  const file = "/api/game/super-agent/uploads/u1";
  expect((await request(file, "GET", { cookie: "og_session=game-fixture" })).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
  const result = await request(file, "GET", { ...access, range: "bytes=0-" });
  expect(await result.text()).toBe("file");
  expect(send).toHaveBeenCalledTimes(3);
  const input = send.mock.lastCall?.[0];
  expect(input?.url).toBe(fixedGame + "/cloud-api/super-agent/uploads/u1");
  expect(input?.headers.get("cookie")).toBe("om_session=game-fixture");
  expect(input?.headers.get("range")).toBe("bytes=0-");
  expect((await request(asset, "HEAD", { cookie })).status).toBe(200);
  expect(send.mock.lastCall?.[0].method).toBe("HEAD");
  const play = "/api/game/games/g1/play/";
  expect((await request(play + "cover.webp", "GET", {})).status).toBe(200);
  expect(send.mock.lastCall?.[0].headers.has("cookie")).toBe(false);
  expect(
    (await request(play + "game.js", "GET", { ...access, "sec-fetch-dest": "script" })).status,
  ).toBe(404);
});

it("rejects export redirects without a configured storage origin on fixed Test", async () => {
  const { request } = fixture(() => Response.redirect("https://objects.example/video.mp4"));
  expect((await request("/api/game/exports/e/download")).status).toBe(502);
});
