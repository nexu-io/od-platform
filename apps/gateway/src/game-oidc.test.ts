import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { expect, it, vi } from "vitest";
import session from "../../../registry/game-session.json" with { type: "json" };
import mount from "../../../registry/game-mount.json" with { type: "json" };
import { createGateway, type GatewayOptions } from "./app.ts";
import { fixedGame } from "./game-mount.ts";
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

it("refuses mismatched and incomplete identities before project or stream access", async () => {
  const normal = identity("motion");
  for (const owner of [
    { ...normal, user: { ...normal.user, appUserId: "different" } },
    { ...normal, user: { id: "motion" } },
    { ...normal, workspaces: [{ id: "motion", externalWorkspaceId: "other" }] },
    { ...normal, workspaces: [{ id: "motion" }] },
    { ...normal, workspaces: [...normal.workspaces, ...normal.workspaces] },
    { ...normal, activeWorkspaceId: "missing" },
  ]) {
    const { request, send } = fixture(undefined, owner);
    for (const path of ["games/g1", "super-agent/chats/c1/events"]) {
      expect((await request("/api/game/" + path)).status).toBe(403);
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
  const { app, send } = fixture();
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
    const read = (extra: string[] = []) =>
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
          { host: "127.0.0.1", port: address.port, path: privatePath, headers, agent: false },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on("error", reject);
        req.end();
      });
    expect(await read()).toBe(403);
    peer = "10.10.1.10";
    expect(await read(["Host", testHost])).toBe(403);
    expect(await read(["Sec-Fetch-Site", "same-origin"])).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect(await read()).toBe(200);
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
