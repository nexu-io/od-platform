import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from "vitest";
import mount from "../../../registry/game-mount.json" with { type: "json" };
import session from "../../../registry/game-session.json" with { type: "json" };
import { createGateway, type GatewayOptions } from "./app.ts";
import { readGameSigning } from "./env.ts";
import { initialPointer } from "./pointers/model.ts";
import { GAME_TEST_SERVICE } from "./game-mount.ts";
import { observeRequest, completionLog } from "./request-observation.ts";

// Synthetic Ed25519 seed for unit tests only.
const key = createPrivateKey({
  format: "der",
  type: "pkcs8",
  key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.alloc(32, 42),
  ]),
});
const iat = 1800000000;
const host = "apps-test.powerformer.net";
const origin = "https://" + host;
const cookie = "om_session=fixture";
const bytes = '{"patch":{"speed":2},"expectedRevision":"rev1"}';
const assertName = "x-od-game-assertion";
const membership = { id: "local", externalWorkspaceId: "workspace1", role: "editor" };
const me = {
  authMode: "oidc",
  authenticated: true,
  authMethod: "session_cookie",
  role: "owner",
  scopes: ["projects:write", "other", "projects:read", "projects:read"],
  user: { id: "local-user", appUserId: "app1" },
  activeWorkspaceId: "local",
  workspaces: [membership],
};
const registry = {
  gameTestPartition: "game-mount-1214",
  appDelivery: ["game"],
  sharedSessionCookies: { motion: "om_session" },
  products: [
    { name: "motion", serviceUrl: session.motionService },
    { name: "game", serviceUrl: GAME_TEST_SERVICE },
  ],
};
const motion = vi.fn<(req: Request) => Promise<Response>>();
const game = vi.fn<(req: Request) => Promise<Response>>();
const signing = { path: "", kid: "fixture", start: String(iat), end: String(iat + 86400) };
const options: GatewayOptions = {
  registry: { ...registry, gameCatalogueOwner: "game" },
  deployment: "test",
  upstreamTimeoutMs: 200,
  gameSigning: signing,
  appStore: "unused",
  shellDir: "unused",
  appPointers: new Map([
    ["game", async () => initialPointer({ app: "game", environment: "test" })],
  ]),
  releaseId: "test-release",
  responseHeaderHosts: new Set([host]),
  fetch: (req) => (req.url === session.motionService + "/auth/me" ? motion(req) : game(req)),
};
let directory: string;
let port: number;
let peer = "10.10.1.10";
let encrypted = false;
const server = createServer();
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "game-test-"));
  signing.path = join(directory, "unit-test.pem");
  await writeFile(signing.path, key.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const handle = getRequestListener(createGateway(options).fetch, { overrideGlobalObjects: false });
  server.on("request", (req, res) => {
    Object.defineProperty(req.socket, "remoteAddress", { value: peer, configurable: true });
    if (encrypted) Object.defineProperty(req.socket, "encrypted", { value: true });
    observeRequest(req, res, { env: "test" }, options.releaseId);
    return handle(req, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  port = address.port;
});
beforeEach(() => {
  encrypted = false;
  peer = "10.10.1.10";
  vi.spyOn(Date, "now").mockReturnValue(iat * 1000);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(completionLog, "write").mockImplementation(() => {});
  game.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  motion.mockReset().mockImplementation(async () => Response.json(me));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await rm(directory, { recursive: true, force: true });
});

type Call = {
  prefix?: string;
  method?: string;
  body?: string | Buffer;
  headers?: Record<string, string | string[] | undefined>;
};
function call(
  suffix: string,
  { prefix = "/api/game", method = "GET", headers = {}, body }: Call = {},
) {
  const fields: Record<string, string | string[] | undefined> = {
    host,
    "x-forwarded-proto": "https",
    cookie,
    ...(method !== "GET" && { origin, "content-type": "application/json; charset=UTF-8" }),
    ...headers,
  };
  const raw = Object.entries(fields).flatMap(([name, value]) =>
    value === undefined ? [] : [value].flat().flatMap((item) => [name, item]),
  );
  return new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; text: string }>(
    (resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, path: prefix + suffix, method, headers: raw, agent: false },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            text += chunk;
          });
          res.once("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
          res.once("error", reject);
        },
      );
      req.once("error", reject);
      if (body) req.write(body);
      req.end();
    },
  );
}

function signed(req: Request) {
  const token = req.headers.get(assertName) ?? "";
  expect(token.length).toBeLessThanOrEqual(4096);
  const [header = "", payload = "", signature = "", extra] = token.split(".");
  expect(extra).toBeUndefined();
  expect(
    verify(
      null,
      Buffer.from(header + "." + payload),
      createPublicKey(key),
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);
  expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
    alg: "EdDSA",
    typ: "od-game-test+jwt",
    kid: "fixture",
  });
  return JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
}

it("requires the complete fixed Test signing configuration", async () => {
  expect(readGameSigning()).toBeUndefined();
  vi.stubEnv("OD_GAME_SIGNING_KID", "fixture");
  expect(readGameSigning).toThrow(/Game signing|fixed Test/u);
  vi.stubEnv("OD_GAME_SIGNING_KEY_PATH", signing.path);
  vi.stubEnv("OD_GAME_SIGNING_START", signing.start);
  vi.stubEnv("OD_GAME_SIGNING_END", signing.end);
  expect(readGameSigning()).toEqual(signing);
  vi.stubEnv("OD_GAME_SIGNING_EXTRA", "unexpected");
  expect(readGameSigning).toThrow("Invalid Game signing settings");
  const other = join(directory, "wrong-algorithm.pem");
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  await writeFile(other, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  for (const change of [
    { path: undefined },
    { path: "relative" },
    { path: directory },
    { path: other },
    { kid: "bad id" },
    { kid: "a".repeat(65) },
    { start: "1.0" },
    { end: String(iat) },
    { end: String(iat + 86401) },
  ])
    expect(() => createGateway({ ...options, gameSigning: { ...signing, ...change } })).toThrow(
      /Game signing|fixed Test/u,
    );
  for (const change of [
    { gameTestPartition: "game-mount-other" },
    { appDelivery: [] },
    { sharedSessionCookies: { motion: "other" } },
    ...registry.products.map((item) => ({
      products: registry.products.map((p) =>
        p === item ? { ...p, serviceUrl: "http://other.invalid" } : p,
      ),
    })),
  ])
    expect(() => createGateway({ ...options, registry: { ...registry, ...change } })).toThrow(
      /Game signing|fixed Test/u,
    );
  for (const deployment of ["prod", "staging", ""])
    expect(() => createGateway({ ...options, deployment })).toThrow(/Game signing|fixed Test/u);
});

it("keeps the unsigned proxy independent and denies missing Node bindings", async () => {
  const disabled = createGateway({ ...options, gameSigning: undefined });
  const url = origin + "/api/game/games";
  expect((await disabled.request(url, { headers: { cookie } })).status).toBe(200);
  expect((await disabled.request(url + "/g1")).status).toBe(404);
  expect((await disabled.request(url, { headers: { [assertName]: "" } })).status).toBe(400);
  expect((await createGateway(options).request(url, { headers: { cookie } })).status).toBe(400);
  expect(motion).not.toHaveBeenCalled();
  expect(game).toHaveBeenCalledTimes(1);
});

it("signs the exact commit bytes, uses the lesser role and drops all browser authority", async () => {
  const headers = {
    cookie: "other=ignored; " + cookie,
    authorization: "unused",
    "x-user-id": "unused",
    "x-od-release": "unused",
    "x-forwarded-host": "ignored",
    "cf-access-jwt-assertion": "ignored",
    accept: "text/event-stream",
  };
  const result = await call("/games/g1/tuning/commit", { method: "POST", body: bytes, headers });
  expect(result.status).toBe(200);
  expect(result.headers["x-od-release"]).toBe("test-release");
  expect(result.headers["x-od-request-id"]).toBeTruthy();
  expect(result.headers["x-frame-options"]).toBe("DENY");
  const check = motion.mock.calls[0]![0];
  expect(Object.fromEntries(check.headers)).toEqual({ accept: "application/json", cookie, host });
  expect(check.redirect).toBe("manual");
  const req = game.mock.calls[0]![0];
  expect(req.redirect).toBe("manual");
  expect(Object.fromEntries(req.headers)).toEqual({
    origin,
    accept: "application/json",
    "content-type": "application/json",
    [assertName]: expect.any(String),
  });
  expect(await req.text()).toBe(bytes);
  const target = "/cloud-api/games/g1/tuning/commit";
  expect(req.url).toBe(GAME_TEST_SERVICE + target);
  expect(signed(req)).toEqual({
    iss: session.issuer,
    aud: session.audience,
    sub: "app1",
    wid: "workspace1",
    role: "editor",
    scopes: ["projects:read", "projects:write"],
    iat,
    exp: iat + 30,
    jti: expect.stringMatching(/^[\da-f-]{14}4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u),
    method: "POST",
    target,
    origin,
    body: createHash("sha256").update(bytes).digest("base64url"),
  });
});

it("canonicalizes queries once and signs each read with an empty origin and fresh UUID", async () => {
  const id = "ebefbc63-f55e-4d9f-95b7-202570c11aef";
  const ids = new Set();
  for (const [suffix, target] of [
    ["/games?sort=newest&%6cimit=10&cursor=a%20b%2B", "/games?limit=10&cursor=a+b%2B&sort=newest"],
    [
      "/games/g1/card?details=play&templatePublicationId=" + id,
      "/games/g1/card?templatePublicationId=" + id + "&details=play",
    ],
    ["/games", "/games"],
    ["/games/g1", "/games/g1"],
    ["/games/g1/tuning", "/games/g1/tuning"],
  ] as const) {
    expect((await call(suffix, { headers: { origin } })).status).toBe(200);
    const req = game.mock.calls.at(-1)![0];
    expect([...req.headers.keys()]).toEqual(["accept", assertName]);
    expect(req.url).toBe(GAME_TEST_SERVICE + "/cloud-api" + target);
    const claims = signed(req);
    expect(claims).toMatchObject({
      method: "GET",
      origin: "",
      target: "/cloud-api" + target,
      body: createHash("sha256").digest("base64url"),
    });
    ids.add(claims.jti);
  }
  expect(ids.size).toBe(5);
  expect(motion).toHaveBeenCalledTimes(5);
});

it("keeps anonymous targets credential-free and never treats invalid sessions as guests", async () => {
  for (const suffix of [
    "/games?private=1&limit=5",
    "/healthz",
    "/games/external-feed",
    "/agent-runtimes",
  ]) {
    const response = await call(suffix, {
      headers: { cookie: suffix.startsWith("/games?") ? "other=guest" : cookie },
    });
    expect(response.status).toBe(200);
    const req = game.mock.calls.at(-1)![0];
    expect(Object.fromEntries(req.headers)).toEqual({ accept: "application/json" });
    expect(req.url).not.toContain("private");
  }
  expect((await call("/games/g1", { headers: { cookie: undefined } })).status).toBe(401);
  for (const value of [
    "om_session=",
    "om_session",
    cookie + "; " + cookie,
    "om_session =ambiguous",
    "om_session=bad%XX",
    "other=x, om_session=ambiguous",
  ]) {
    expect((await call("/games", { headers: { cookie: value } })).status).toBe(401);
  }
  expect((await call("/games", { headers: { cookie: "a=" + "a".repeat(8192) } })).status).toBe(400);
  expect(motion).not.toHaveBeenCalled();
  expect(game).toHaveBeenCalledTimes(4);
});

it("rejects ambiguous targets, task paths and every unlisted operation before proxying", async () => {
  for (const path of [
    "/../auth/me",
    "/games/../games",
    "/games/%2e%2E/games",
    "/games//id",
    "/games/",
    "/games/id%2fcard",
    "/games/id#fragment",
    "/games/id/card?templatePublicationId=ABC",
    "/games/id/card?details=other",
    "/games?",
    "/games?limit=101",
    "/games?limit=0",
    "/games?offset=-1",
    "/games?cursor=%FF",
    "/games?cursor=%",
    "/games?limit=1&%6cimit=2",
    "/games?locale=en&&limit=1",
    "/games?category=",
    "/games?unknown=1",
    "/games?cursor=" + "x".repeat(2048),
    "/games?cursor=" + "~".repeat(700),
  ]) {
    expect((await call(path)).status).toBe(400);
  }
  for (const path of [
    "/games/" + "a".repeat(129),
    "/games/search",
    "/games/import",
    "/games/external-cover/card",
    "/games/random-trial",
    "/games/g1/preview-url",
    "/games/g1/export",
    "/games/g1/publish",
    "/super-agent/capabilities",
    "/super-agent/preferences",
    "/super-agent/chats",
    "/super-agent/chats/c1",
    "/super-agent/chats/c1/events",
  ]) {
    expect((await call(path)).status).toBe(404);
  }
  for (const path of [
    "/super-agent/chats",
    "/super-agent/chats/c1/turn",
    "/super-agent/chats/c1/stop",
  ]) {
    expect((await call(path, { method: "POST", body: "{}" })).status).toBe(404);
  }
  expect((await call("/games/g1", { method: "DELETE" })).status).toBe(404);
  expect(game).not.toHaveBeenCalled();
  expect(motion).not.toHaveBeenCalled();
});

it("uses distinct raw headers and accepts forwarded HTTPS only from Test ingress", async () => {
  for (const name of [
    "host",
    "cookie",
    "origin",
    "content-type",
    "content-encoding",
    "sec-fetch-site",
    "x-forwarded-proto",
  ]) {
    expect((await call("/games", { headers: { [name]: [host, host] } })).status).toBe(400);
  }
  for (const name of [assertName, "x-method-override", "x-http-method", "x-http-method-override"])
    expect((await call("/games", { headers: { [name]: "" } })).status).toBe(400);
  for (const headers of [
    { origin: "https://other.invalid" },
    { "sec-fetch-site": "cross-site" },
    { host: "other.invalid", "x-forwarded-host": host },
    { "x-forwarded-proto": undefined },
  ]) {
    expect((await call("/games", { headers })).status).toBe(403);
  }
  peer = "127.0.0.1";
  expect((await call("/games")).status).toBe(403);
  expect(motion).not.toHaveBeenCalled();
  expect(game).not.toHaveBeenCalled();
});

it("bounds the stream and requires a JSON object, stable create id and commit revision", async () => {
  const write = { method: "POST", body: "{}" };
  expect((await call("/games", { ...write, headers: { origin: undefined } })).status).toBe(403);
  for (const headers of [
    { "content-encoding": "gzip" },
    { "content-type": "text/plain" },
    { "content-type": "application/json; charset=latin1" },
  ])
    expect((await call("/games", { ...write, headers })).status).toBe(415);
  expect((await call("/games", { headers: { "content-length": "2" }, body: "{}" })).status).toBe(
    400,
  );
  for (const body of [
    "{",
    "[]",
    "null",
    Buffer.from([255]),
    '{"prompt":"demo"}',
    '{"requestId":"x","prompt":"hello","workspaceId":"other"}',
  ])
    expect((await call("/games", { ...write, body })).status).toBe(400);
  expect((await call("/games/g1/tuning/commit", write)).status).toBe(400);
  for (const [path, method, size] of [
    ["/games", "POST", 524288],
    ["/games/g1/tuning/draft", "PUT", 65536],
    ["/games/g1/tuning/commit", "POST", 65536],
  ] as const)
    expect(
      (
        await call(path, {
          method,
          headers: { "transfer-encoding": "chunked" },
          body: " ".repeat(size + 1),
        })
      ).status,
    ).toBe(413);
  expect(motion).not.toHaveBeenCalled();
  expect(game).not.toHaveBeenCalled();
  for (const [path, method, body] of [
    ["/games", "POST", '{"prompt":"Game","requestId":"r1"}'],
    ["/games/g1/update-meta", "POST", '{ "title": "世界" }'],
    ["/games/g1/tuning/draft", "PUT", '{"patch":{"speed":2}}'],
  ] as const) {
    expect((await call(path, { method, body })).status).toBe(200);
    const req = game.mock.calls.at(-1)![0];
    expect(await req.text()).toBe(body);
    expect(signed(req)).toMatchObject({
      method,
      origin,
      body: createHash("sha256").update(body).digest("base64url"),
    });
  }
});

it("distinguishes stale sessions, permission denials and authentication outages", async () => {
  for (const [response, status] of [
    [new Response(null, { status: 401 }), 401],
    [new Response(null, { status: 403 }), 401],
    [Response.json({ authenticated: false }), 401],
    [Response.json({ ...me, authMethod: "bearer" }), 401],
    [Response.json({ ...me, authMode: "guest" }), 401],
    [Response.json({ ...me, workspaces: [] }), 403],
    [Response.json({ ...me, workspaces: [membership, membership] }), 403],
    [Response.json({ ...me, role: "unknown" }), 403],
    [Response.json({ ...me, scopes: ["projects:write"] }), 403],
    [Response.json({ ...me, user: { id: "only-local" } }), 503],
    [Response.json({ ...me, workspaces: [{ ...membership, externalWorkspaceId: null }] }), 503],
    [Response.redirect("https://other.invalid"), 503],
    [new Response(null, { status: 500 }), 503],
    [new Response(JSON.stringify(me)), 503],
    [Response.json({ ...me, extra: "x".repeat(65536) }), 503],
    [new Response("{", { headers: { "content-type": "application/json" } }), 503],
  ] as const) {
    motion.mockResolvedValueOnce(response);
    expect((await call("/games")).status).toBe(status);
  }
  motion.mockRejectedValueOnce(new Error("network"));
  expect((await call("/games")).status).toBe(503);
  for (const change of [
    { scopes: ["projects:read"] },
    { role: "viewer" },
    { workspaces: [{ ...membership, role: "viewer" }] },
  ]) {
    motion.mockResolvedValueOnce(Response.json({ ...me, ...change }));
    expect((await call("/games/g1/tuning/commit", { method: "POST", body: bytes })).status).toBe(
      403,
    );
  }
  expect(game).not.toHaveBeenCalled();
});

it("rechecks expiry after Motion and never falls back on the mixed route", async () => {
  const clock = vi.mocked(Date.now);
  clock.mockReturnValue((iat - 1) * 1000);
  expect((await call("/games")).status).toBe(401);
  expect(motion).not.toHaveBeenCalled();
  clock.mockReturnValue((iat + 86400 - 30) * 1000);
  motion.mockImplementationOnce(async () => {
    clock.mockReturnValue((iat + 86400 - 29) * 1000);
    return Response.json(me);
  });
  expect((await call("/games")).status).toBe(401);
  expect(game).not.toHaveBeenCalled();
  expect((await call("/games", { headers: { cookie: undefined } })).status).toBe(200);
});

it("keeps typed conflicts while dropping upstream headers and private error details", async () => {
  const headers = {
    "set-cookie": "internal=1",
    location: "https://other.invalid",
    "access-control-allow-origin": "*",
    "x-internal": "private",
    "x-od-release": "private",
  };
  game.mockResolvedValueOnce(
    Response.json(
      {
        code: "revision_conflict",
        message: "private",
        error: "private",
        details: { currentRevision: "rev2", currentVersionId: null, stack: "private" },
      },
      { status: 409, headers },
    ),
  );
  const response = await call("/games/g1/tuning/commit", { method: "POST", body: bytes });
  expect(response.status).toBe(409);
  expect(response.text).not.toContain("private");
  expect(JSON.parse(response.text)).toMatchObject({
    code: "revision_conflict",
    details: { currentRevision: "rev2", currentVersionId: null },
  });
  expect(response.headers).toMatchObject({
    "content-type": "application/json",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "x-od-release": "test-release",
  });
  for (const name of ["set-cookie", "location", "access-control-allow-origin", "x-internal"])
    expect(response.headers[name]).toBeUndefined();
  for (const [result, status] of [
    [Response.json({ code: "private" }, { status: 429 }), 429],
    [Response.json({ code: "AUTH_UNAVAILABLE", error: "private" }, { status: 503 }), 503],
    [Response.json({ error: "private" }, { status: 503 }), 502],
    [Response.redirect("https://other.invalid"), 502],
    [new Response("private"), 502],
    [new Response("{", { headers: { "content-type": "application/json" } }), 502],
  ] as const) {
    game.mockResolvedValueOnce(result);
    const reply = await call("/games/g1");
    expect(reply.status).toBe(status);
    expect(reply.text).not.toContain("private");
  }
});

const hang = (req: Request) =>
  new Promise<Response>((_, reject) => {
    req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true });
  });

it("classifies Motion and Game deadlines without retrying either request", async () => {
  motion.mockImplementationOnce(hang);
  expect((await call("/games")).status).toBe(503);
  expect(game).not.toHaveBeenCalled();
  game.mockImplementationOnce(hang);
  expect((await call("/games")).status).toBe(504);
  expect(motion).toHaveBeenCalledTimes(2);
  expect(game).toHaveBeenCalledTimes(1);
});

it("does not log credentials, identifiers, query values or body data", async () => {
  const response = await call(
    "/games/privateGame/card?templatePublicationId=ebefbc63-f55e-4d9f-95b7-202570c11aef",
  );
  expect(response.status).toBe(200);
  expect(
    (
      await call("/games/privateGame/update-meta", {
        method: "POST",
        body: '{"title":"privateTitle"}',
      })
    ).status,
  ).toBe(200);
  const logs = JSON.stringify([
    vi.mocked(console.log).mock.calls,
    vi.mocked(completionLog.write).mock.calls,
  ]);
  expect(logs).toContain(response.headers["x-od-request-id"]);
  expect(logs).not.toMatch(
    /privateGame|privateTitle|ebefbc63|om_session|fixture|workspace1|app1|eyJ/u,
  );
});

it("keeps public probes and directories independent of browser credentials", async () => {
  peer = "127.0.0.1";
  for (const path of ["/healthz", "/games/external-feed", "/agent-runtimes"]) {
    for (const value of ["om_session=", "om_session=%invalid", "other=" + "a".repeat(8192)]) {
      const headers = {
        host: "probe.internal",
        cookie: value,
        "sec-fetch-site": "none",
        "x-forwarded-proto": undefined,
      };
      expect((await call(path, { headers })).status).toBe(200);
      expect(Object.fromEntries(game.mock.calls.at(-1)![0].headers)).toEqual({
        accept: "application/json",
      });
    }
  }
  for (const headers of [{ [assertName]: "" }, { "x-http-method-override": "POST" }])
    expect((await call("/healthz", { headers })).status).toBe(400);
  expect((await call("/healthz", { body: "{}", headers: { "content-length": "2" } })).status).toBe(
    400,
  );
  peer = "10.10.0.20";
  const direct = { "sec-fetch-site": "none" };
  expect((await call("/games", { headers: { ...direct, cookie: undefined } })).status).toBe(200);
  expect((await call("/games", { headers: { ...direct, cookie: "om_session=" } })).status).toBe(
    401,
  );
  expect((await call("/games", { headers: direct })).status).toBe(403);
  expect(game).toHaveBeenCalledTimes(10);
  expect(motion).not.toHaveBeenCalled();
});

it("accepts exact Test subnet peers, mapped addresses and direct TLS", async () => {
  for (peer of ["10.10.0.0", "10.10.1.255", "::ffff:10.10.1.42"]) {
    expect((await call("/games/g1")).status).toBe(200);
  }
  for (peer of ["10.10.0.256", "10.10.2.0", "::ffff:10.10.0.999", "::1"]) {
    expect((await call("/games/g1")).status).toBe(403);
  }
  encrypted = true;
  expect((await call("/games/g1", { headers: { "x-forwarded-proto": undefined } })).status).toBe(
    200,
  );
  expect(motion).toHaveBeenCalledTimes(4);
});

it("returns not found for unlisted Game prefixes without touching upstreams", async () => {
  for (const path of ["/auth/game/me", "/cloud-api/games/external-feed"]) {
    const response = await call(path, { prefix: "" });
    expect(response.status).toBe(404);
    expect(JSON.parse(response.text)).toMatchObject({ code: "NOT_FOUND" });
  }
  expect(motion).not.toHaveBeenCalled();
  expect(game).not.toHaveBeenCalled();
});

it("limits the published bookmark exception to the unsigned gateway", async () => {
  const disabled = createGateway({ ...options, gameSigning: undefined });
  const base = "/games/" + mount.template;
  const preview = base + "/preview-url?kind=template&templatePublicationId=" + mount.publication;
  const card = {
    id: mount.template,
    source: "template",
    status: "published",
    templatePublicationId: mount.publication,
  };
  const play = {
    kind: "template",
    isolated: true,
    url:
      mount.previewOrigin +
      "/motion-api" +
      base +
      "/play/entry?templatePublicationId=" +
      mount.publication,
  };
  for (const [suffix, data] of [
    [base + "/card", card],
    [preview, play],
  ] as const) {
    game.mockResolvedValueOnce(Response.json(data));
    const response = await disabled.request(origin + "/api/game" + suffix, { headers: { cookie } });
    expect(await response.json()).toEqual(data);
    expect(game.mock.calls.at(-1)![0].headers.has(assertName)).toBe(false);
  }
  expect((await call(preview)).status).toBe(404);
  expect((await call(base + "/card", { headers: { cookie: undefined } })).status).toBe(401);
  expect((await call(base + "/card")).status).toBe(200);
  expect(signed(game.mock.calls.at(-1)![0]).target).toBe("/cloud-api" + base + "/card");
  expect(game).toHaveBeenCalledTimes(3);
  expect(motion).toHaveBeenCalledTimes(1);
});

const updateMetadata = (data: Record<string, string>) =>
  call("/games/g1/update-meta", { method: "POST", body: JSON.stringify(data) });

it("matches Game metadata rules for omitted and blank optional fields", async () => {
  for (const field of ["title", "description", "controls"]) {
    for (const value of ["", "  "]) {
      expect((await updateMetadata({ [field]: value })).status).toBe(400);
    }
  }
  expect(game).not.toHaveBeenCalled();
  expect((await updateMetadata({ description: "Changed" })).status).toBe(200);
});

it("retains the upstream HTTP status on invalid JSON and UTF-8", async () => {
  for (const status of [200, 409]) {
    for (const malformed of ["{", new Uint8Array([255])]) {
      game.mockResolvedValueOnce(
        new Response(malformed, { status, headers: { "content-type": "application/json" } }),
      );
      expect((await call("/games/g1")).status).toBe(502);
      const event = JSON.parse(String(vi.mocked(completionLog.write).mock.calls.at(-1)?.[0]));
      expect(event).toMatchObject({ status: 502, upstream_status: status });
    }
  }
});
