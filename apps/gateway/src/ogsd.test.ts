import { afterEach, expect, it, vi } from "vitest";
import { ogsdApi, ogsdBase, ogsdDual, ogsdOrigin } from "../../../registry/ogsd-game.ts";
import { laneOptions as options, initial, laneShell } from "../../../scripts/lib/ogsd-fixture.ts";
import { payload } from "../../../scripts/lib/motion-release-fixture.ts";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { createGateway } from "./app.ts";
import { readMotionMount } from "./env.ts";
import { gameFullSiteRoute } from "./game-full-site-route.ts";
import { lookupIdentity } from "./game-oidc.ts";
import { gamePointerApp, mountedReader } from "./game-mount.ts";
import { laneGame } from "./ogsd.ts";
import { withGameOrigins } from "./shell-csp.ts";
import { parseRegistry } from "./registry.ts";

const { mount, registry } = options;
const access = {
  origin: ogsdOrigin,
  cookie: "om_session=owner; omm_session=peer; preference=a",
  "x-od-game-user": "owner",
  "x-od-game-workspace": "local",
  "x-workspace-id": "override",
  authorization: "ignored",
};
const identity = (id: string, appUserId = "same", externalWorkspaceId = "shared") => ({
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { id, appUserId },
  role: "owner",
  activeWorkspaceId: id === "owner" ? "local" : "different",
  workspaces: [{ id: id === "owner" ? "local" : "different", name: "test", externalWorkspaceId }],
});
const id = "ba630373-140d-4b5a-b314-0730212276a0";
function fixture(
  peer = identity("peer"),
  reply = (request: Request) => Response.json({ path: request.url }),
) {
  const send = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) => {
    if (request.url === laneGame.service + "/auth/me") return Response.json(identity("owner"));
    if (request.url === laneGame.motion + "/auth/me") return Response.json(peer);
    return reply(request);
  });
  const app = createGateway({ ...options, fetch: send });
  const request = (
    path: string,
    method = "GET",
    headers: Record<string, string> = access,
    body?: string,
  ) => app.request(ogsdOrigin + path, { method, headers, ...(body && { body }) });
  return { request, send };
}

afterEach(() => vi.unstubAllEnvs());

it.each([
  [502, 200, 200, 2],
  [503, 502, 503, 2],
  [403, 200, 403, 1],
] as const)(
  "checks the site owner after HTTP %i then %i",
  async (first, second, status, attempts) => {
    const { request, send } = fixture();
    send
      .mockResolvedValueOnce(new Response(null, { status: first }))
      .mockResolvedValueOnce(Response.json(identity("owner"), { status: second }));
    const result = await request(ogsdApi + "/account/summary");
    expect(result.status).toBe(status);
    expect(send.mock.calls.map(([req]) => req.url)).toEqual(
      Array(attempts).fill(laneGame.service + "/auth/me"),
    );
  },
);

it("requires the exact Test lane, service pair, session namespace, storage and isolated partition", () => {
  for (const changed of [
    { deployment: "production" },
    { mount: { ...mount, ogsdGame: false, exitOrigin: "https://other" } },
    { mount: { ...mount, exitOrigin: "https://example.org" } },
    { mount: { ...mount, gameService: "http://other" } },
    { registry: { ...registry, gameTestPartition: "game-mount-1214" } },
    { registry: { ...registry, sharedSessionCookies: { motion: "om_session" } } },
    {
      registry: {
        ...registry,
        products: registry.products.map((p) => ({ ...p, serviceUrl: "http://other" })),
      },
    },
    { shellHeaders: { ...options.shellHeaders, gameStorageOrigin: "https://other" } },
    { shellHeaders: { ...options.shellHeaders, gameModelOrigin: "https://other" } },
  ])
    expect(() => createGateway({ ...options, ...changed })).toThrow(/OGSD|fixed Test/u);
  expect(() =>
    parseRegistry(JSON.stringify({ ...registry, gameTestPartition: "game-mount-1214" })),
  ).toThrow(/gameTestPartition/u);
  vi.stubEnv("OD_OGSD_GAME_MOUNT", "1");
  expect(() => readMotionMount()).toThrow(/OGSD/u);
  vi.stubEnv("OD_OGSD_GAME_MOUNT", "yes");
  expect(() => readMotionMount()).toThrow(/OD_OGSD_GAME_MOUNT/u);
});

it("restores the Motion-only registry on a flag-only rollback without reading a staged pointer", async () => {
  const read = vi.fn<() => Promise<typeof initial>>(async () => initial);
  const app = createGateway({
    ...options,
    mount: { ...mount, ogsdGame: false },
    appPointers: new Map([["game", read]]),
  });
  const published = await app.request(ogsdOrigin + "/motion/_shell/__od/registry");
  expect(await published.json()).toMatchObject({ products: [{ name: "motion" }] });
  for (const path of [ogsdBase, ogsdApi + "/games", ogsdDual + ogsdApi + "/account/billing"])
    expect((await app.request(ogsdOrigin + path)).status).toBe(404);
  expect(read).not.toHaveBeenCalled();
  expect(registry.products).toHaveLength(2);
});

it("keeps legacy routes, raw static targets and sibling API segments upstream", () => {
  for (const path of [
    "/?page=game",
    "/game",
    "/auth/login",
    "/motion-api/games",
    "/cloud-api/games",
    "/assets/x.js",
    "/api/games",
    "/studios/gamepad",
    "/studios/game/app.css",
    "/auth/upgrade-handoff?targetPath=/pricing",
    "/mcp",
    "/__od/releases/game/file",
  ])
    expect(gameFullSiteRoute(path, mount)).toBe("upstream");
  for (const path of [
    ogsdBase,
    ogsdBase + "/explore",
    ogsdBase + "/editor/a",
    ogsdBase + "/play/1",
    ogsdApi + "/games",
  ])
    expect(gameFullSiteRoute(path, mount)).toBe("studio");
  for (const path of [
    "/API/game/games",
    "/api%2fgame/games",
    "/studios/game/../game",
    "/studios%2Fgame",
    "/studios//game",
    "/studios/./game",
    "/studios/x/../game",
    "/studios/x/%2e%2e/game/editor/1",
    "/studios\\\\game",
    "/studios%2f%2fgame",
    "/api//game/games",
    "/api/./game/games",
    "/api/x/../game/games",
    "/api\\\\game/games",
    "/api%2f%2fgame/games",
  ])
    expect(gameFullSiteRoute(path, mount)).toBe("invalid");
});

it("binds the Game document and its graph alone, leaving Motion up during a pointer outage", async () => {
  using dir = tempDirectory("ogsd-");
  const { shellDir, fingerprint, version } = await laneShell(dir.path);
  const key = gamePointerApp(
    "game",
    laneGame.partition,
    "test",
    "refly-test-od-release-pointers",
    "us-east-1",
  );
  expect(key).toBe("game-mount-ogsd-bd3dd431");
  const read = vi.fn<() => Promise<typeof initial>>(async () => ({
    ...initial,
    app: key,
    generation: 3,
    stable: version,
    hostFingerprint: [fingerprint],
  }));
  const gateway = () =>
    createGateway({
      ...options,
      shellDir,
      appStore: dir.path,
      appPointers: new Map([["game", mountedReader("game", key, read)]]),
    });
  const app = gateway();
  const page = (path: string, instance = app) =>
    instance.request(ogsdOrigin + path, { headers: { accept: "text/html" } });
  const motion = await (await page("/motion")).text();
  expect(read).not.toHaveBeenCalled();
  expect(motion).not.toContain(laneGame.preview);
  const response = await page(ogsdBase + "/editor/demo");
  expect(response.status).toBe(200);
  const html = await response.text();
  const entry = "/motion/_shell/__od/releases/game/" + version + "/App.js";
  expect(html).toContain(entry);
  expect(html).toContain(laneGame.preview);
  expect(html).not.toContain(laneGame.service);
  expect(html).not.toContain("omm_session");
  const csp = response.headers.get("content-security-policy-report-only");
  expect(csp).toContain("frame-src " + laneGame.preview);
  expect(csp).toContain("connect-src 'self' " + laneGame.storage);
  expect(await (await app.request(ogsdOrigin + entry)).text()).toBe(payload);
  const published = await (await page("/motion/_shell/__od/registry")).text();
  expect(published).not.toContain('"game"');
  read.mockRejectedValue(new Error("unavailable"));
  const failed = gateway();
  expect((await page(ogsdBase, failed)).status).toBe(503);
  expect(await (await page("/motion", failed)).text()).toBe(motion);
});

it("forwards only allowlisted Game operations using the verified session", async () => {
  const { request, send } = fixture();
  for (const [path, method] of [
    ["games/a/tuning/draft", "PUT"],
    ["super-agent/uploads/tickets", "POST"],
    ["super-agent/uploads/" + id + "/confirm", "POST"],
  ] as const) {
    const res = await request(ogsdApi + "/" + path, method);
    expect(res.status).toBe(path.endsWith("tickets") ? 502 : 200);
    const req = send.mock.calls.at(-1)?.[0];
    expect(req?.url).toBe(laneGame.service + "/cloud-api/" + path);
    expect(req?.headers.get("cookie")).toBe("om_session=owner");
    expect(req?.headers.get("authorization")).toBeNull();
    expect(req?.headers.get("x-workspace-id")).toBeNull();
  }
  const save = ogsdApi + "/games/a/tuning/draft";
  expect((await request(save, "PUT", { ...access, origin: "https://other" })).status).toBe(403);
  expect((await request(save, "PUT", { origin: ogsdOrigin })).status).toBe(401);
  const motionOnly = { ...access, cookie: "omm_session=peer" };
  expect((await request(save, "PUT", motionOnly)).status).toBe(401);
  expect((await request(ogsdApi + "/account/summary", "GET", motionOnly)).status).toBe(401);
  for (const [key, code] of [
    ["x-od-game-user", "account_mismatch"],
    ["x-od-game-workspace", "workspace_mismatch"],
  ] as const) {
    const mismatch = await request(save, "PUT", { ...access, [key]: "old" });
    expect(mismatch.status).toBe(403);
    expect(await mismatch.json()).toMatchObject({ code });
  }
  expect((await request(save, "POST")).status).toBe(404);
  expect((await request(ogsdApi + "/games/model-preview-ticket", "POST")).status).toBe(404);
  expect((await request(ogsdApi + "/web-publish/motion/a", "POST")).status).toBe(404);
});

it("pins upload and preview origins and reads immutable dictionaries anonymously", async () => {
  const { request, send } = fixture(undefined, (req) => {
    if (req.url.endsWith("preview-url"))
      return Response.json({
        url: laneGame.preview + "/motion-api/games/a/play/index.html?t=demo",
      });
    if (req.url.endsWith("tickets"))
      return Response.json({
        uploadId: id,
        uploadUrl: laneGame.storage + laneGame.bucket + "test",
      });
    return Response.json(
      { ok: true },
      { headers: { "cache-control": "public, max-age=31536000, immutable" } },
    );
  });
  const dictionary = await request(ogsdApi + "/games/locales/" + "a".repeat(64) + ".json");
  expect(dictionary.headers.get("cache-control")).toContain("immutable");
  expect(send.mock.calls[0]?.[0].headers.has("cookie")).toBe(false);
  expect(await (await request(ogsdApi + "/games/a/preview-url")).json()).toEqual({
    url: laneGame.preview + "/cloud-api/games/a/play/index.html?t=demo",
  });
  expect((await request(ogsdApi + "/super-agent/uploads/tickets", "POST")).status).toBe(200);
});

const play = "/api/game/games/lantern-hop/play/";
const signed = "~t/om_gpt_fixture.signature/";
const publicationId = "ebefbc63-f55e-4d9f-95b7-202570c11aef";
const publication = `.publication/${publicationId}/`;

it("streams nested template images without cookies and private covers with only the verified Game session", async () => {
  const bytes = new Uint8Array([0, 128, 255]);
  const { request, send } = fixture(
    undefined,
    () =>
      new Response(bytes, {
        headers: {
          "content-type": "image/webp",
          "set-cookie": "om_session=other",
          "access-control-allow-origin": "*",
          "cache-control": "public",
        },
      }),
  );
  for (const [file, headers] of [
    [signed + "themes/original.webp?rev=1&v=a%2Fb", {}],
    [signed + "assets/fox.webp", { cookie: "omm_session=peer" }],
    [signed + "heroes/h0.webp", access],
    ["cover.webp", access],
    [signed + publication + "heroes/h1.webp", access],
  ] as const) {
    send.mockClear();
    const response = await request(play + file, "GET", headers);
    expect(response.status).toBe(200);
    expect(await response.bytes()).toEqual(bytes);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    const upstream = send.mock.lastCall?.[0];
    expect(upstream?.url).toBe(laneGame.service + "/cloud-api/games/lantern-hop/play/" + file);
    expect(upstream?.headers.get("cookie")).toBe(headers === access ? "om_session=owner" : null);
    expect(send).toHaveBeenCalledTimes(headers === access ? 2 : 1);
  }
});

it.each(["GET", "HEAD"])("relays pinned gallery images unchanged with %s", async (method) => {
  const { request, send } = fixture(
    undefined,
    () =>
      new Response(method === "HEAD" ? null : "image", {
        headers: { "content-type": "image/webp" },
      }),
  );
  for (const name of [
    "themes/original",
    "themes/space",
    "themes/xmas",
    "themes/sea",
    "assets/fox",
    "heroes/h0",
    "heroes/h1",
  ]) {
    const path = play + publication + name + ".webp";
    expect(gameFullSiteRoute(path, mount)).toBe("studio");
    const response = await request(path, method, {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(method === "HEAD" ? "" : "image");
    const upstream = send.mock.lastCall?.[0];
    expect(upstream?.method).toBe(method);
    expect(upstream?.url).toBe(laneGame.service + path.replace(ogsdApi, "/cloud-api"));
    expect(upstream?.headers.has("cookie")).toBe(false);
  }
});

it("rejects malformed pins, hidden paths and writes before contacting Game", async () => {
  const { request, send } = fixture();
  for (const prefix of [
    ".publication/",
    ".publication/invalid/",
    `.publication/${publicationId.toUpperCase()}/`,
    `.publication/${publicationId.slice(1)}/`,
    `.publication/g${publicationId.slice(1)}/`,
    `.revision/${publicationId}/`,
    "themes/" + publication,
    publication + publication,
    publication + ".hidden/",
    publication + signed,
  ]) {
    const response = await request(play + prefix + "original.webp");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  }
  for (const name of ["index.html", "game.js", "icon.svg"])
    expect((await request(play + publication + name)).status).toBe(404);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    expect((await request(play + publication + "heroes/h0.webp", method)).status).toBe(404);
  for (const segment of [".", "..", "%2e", "%2e%2e", "", "a\\b", "a%5cb", "a%2fb"])
    expect(gameFullSiteRoute(play + publication + segment + "/fox.webp", mount)).toBe("invalid");
  expect(gameFullSiteRoute(play + "%2epublication/" + publicationId + "/fox.webp", mount)).toBe(
    "invalid",
  );
  expect(send).not.toHaveBeenCalled();
});

it.each([404, 503])("discards upstream cache directives on play image error %i", async (status) => {
  const { request, send } = fixture();
  send.mockResolvedValueOnce(
    new Response(null, { status, headers: { "cache-control": "private, max-age=14400" } }),
  );
  const response = await request(play + publication + "themes/original.webp", "GET", {});
  expect(send).toHaveBeenCalledTimes(1);
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("keeps executable previews, noncanonical play paths and non-GET requests out of the image relay", async () => {
  const { request, send } = fixture();
  for (const name of [
    "index.html",
    "game.js",
    "icon.svg",
    "data.json",
    "~t/a.webp",
    "a//b.webp",
    "a%2fb.webp",
    "a%252fb.webp",
    "a%5cb.webp",
  ])
    expect((await request(play + name)).status).toBe(404);
  for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE"])
    expect((await request(play + signed + "cover.webp", method)).status).toBe(404);
  for (const file of [
    "../cover.webp",
    "%2e%2e/cover.webp",
    "a%2Fb.webp",
    "a%252fb.webp",
    "a\\b.webp",
  ])
    expect(gameFullSiteRoute(play + file, mount)).toBe("invalid");
  expect((await request(play + "cover.webp", "GET", { origin: "https://other" })).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});

it("fails closed on invalid preview media, redirects and expired sessions", async () => {
  const { request, send } = fixture();
  for (const type of ["text/html", "image/svg+xml", "image/png", "application/json"]) {
    send.mockResolvedValueOnce(new Response("unexpected", { headers: { "content-type": type } }));
    expect((await request(play + "cover.webp", "GET", {})).status).toBe(502);
  }
  send.mockResolvedValueOnce(Response.redirect("https://other.invalid"));
  expect((await request(play + "cover.webp", "GET", {})).status).toBe(502);
  send.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await request(play + "cover.webp", "GET", {})).status).toBe(403);
  send.mockClear();
  send.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await request(play + "cover.webp")).status).toBe(401);
  expect(send).toHaveBeenCalledTimes(1);
});

it("preserves turn JSON and delivers chat and tool patches as separate SSE frames", async () => {
  const channel = new TransformStream<Uint8Array, Uint8Array>();
  const { request, send } = fixture(undefined, (req) =>
    req.method === "POST"
      ? Response.json({ conversation: {} })
      : new Response(channel.readable, {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        }),
  );
  const chat = "/api/game/super-agent/chats/c1/";
  const body = '{"studio":"game", "prompt":"read project"}';
  const turn = await request(
    chat + "turn",
    "POST",
    { ...access, "content-type": "application/json" },
    body,
  );
  expect(turn.status).toBe(200);
  const posted = send.mock.lastCall?.[0];
  expect(posted?.url).toBe(laneGame.service + "/cloud-api/super-agent/chats/c1/turn");
  expect(posted?.headers.get("content-type")).toBe("application/json");
  expect(await posted?.text()).toBe(body);
  const response = await request(chat + "events", "GET", {
    ...access,
    accept: "text/event-stream",
    "last-event-id": "9",
  });
  const events = send.mock.lastCall?.[0];
  expect(events?.url).toBe(laneGame.service + "/cloud-api/super-agent/chats/c1/events");
  expect(events?.headers.get("accept")).toBe("text/event-stream");
  expect(events?.headers.get("last-event-id")).toBe("9");
  expect(events?.headers.get("cookie")).toBe("om_session=owner");
  const writer = channel.writable.getWriter();
  const reader = response.body!.getReader();
  for (const frame of [
    "id: 10\nevent: chat\ndata: {}\n\n",
    'id: 11\nevent: chat-patch\ndata: {"base":"10","tool":"opendesign_project_read"}\n\n',
  ]) {
    const bytes = new TextEncoder().encode(frame);
    const write = writer.write(bytes);
    expect((await reader.read()).value).toEqual(bytes);
    await write;
  }
  await writer.close();
  expect((await reader.read()).done).toBe(true);
});

const billing = ogsdDual + ogsdApi + "/account/billing";
const gameOnly = { ...access, cookie: "om_session=owner" };

it("reads billing with the verified Game session and checks Motion as soon as it appears", async () => {
  const { request, send } = fixture(identity("peer", "other"));
  const result = await request(billing, "GET", gameOnly);
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  expect(send.mock.calls.map(([req]) => [req.url, req.headers.get("cookie")])).toEqual([
    [laneGame.service + "/auth/me", gameOnly.cookie],
    [laneGame.service + "/motion-api/account/summary", gameOnly.cookie],
  ]);
  expect((await request(billing)).status).toBe(403);
  const intent = { ...gameOnly, cookie: gameOnly.cookie + "; omm_oidc_intent=choice" };
  expect((await request(billing + "?refresh=true", "GET", intent)).status).toBe(200);
  expect(send.mock.lastCall?.[0].url).toBe(
    laneGame.service + "/motion-api/account/summary?refresh=true",
  );
});

it("keeps the Game user and workspace pinned even before Motion login", async () => {
  const { request, send } = fixture();
  for (const key of ["x-od-game-user", "x-od-game-workspace"]) {
    expect((await request(billing, "GET", { ...gameOnly, [key]: "stale" })).status).toBe(403);
  }
  expect(send.mock.calls.map(([req]) => req.url)).toEqual(
    Array(2).fill(laneGame.service + "/auth/me"),
  );
});

it("rejects expired Game or Motion sessions without retrying billing", async () => {
  const { request, send } = fixture();
  send.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect((await request(billing, "GET", gameOnly)).status).toBe(401);
  send
    .mockResolvedValueOnce(Response.json(identity("owner")))
    .mockResolvedValueOnce(Response.json({ authenticated: false }));
  const sso = { ...access, cookie: gameOnly.cookie + "; omm_sso_session_0123456789abcdef=expired" };
  expect((await request(billing, "GET", sso)).status).toBe(401);
  expect(send.mock.calls.map(([req]) => req.url)).toEqual([
    laneGame.service + "/auth/me",
    laneGame.service + "/auth/me",
    laneGame.motion + "/auth/me",
  ]);
});

it("rejects missing Game, invalid Motion cookies and unpaired publishing before forwarding", async () => {
  const { request, send } = fixture();
  for (const [cookie, status] of [
    ["", 401],
    ["omm_session=peer", 401],
    ["om_session=owner; omm_session=", 401],
    ["om_session=owner; omm_sso_session_0123456789abcdef=", 401],
    ["om_session=owner; omm_session=a b", 400],
    ["om_session=owner; omm_session=a,b", 400],
    ["om_session=owner; omm_session", 400],
    ["om_session=owner; omm_session=a; omm_session=b", 400],
  ] as const)
    expect((await request(billing, "GET", { ...access, cookie })).status).toBe(status);
  expect((await request(ogsdApi + "/account/billing", "GET", gameOnly)).status).toBe(404);
  expect((await request(billing, "POST", gameOnly)).status).toBe(404);
  for (const product of ["motion", "design"]) {
    const url = ogsdDual + ogsdApi + "/web-publish/" + product + "/a";
    for (const method of ["GET", "POST", "DELETE"])
      expect((await request(url, method, gameOnly)).status).toBe(401);
  }
  expect(send).not.toHaveBeenCalled();
});

it("compares external identities for billing and publishing when both sessions are present", async () => {
  for (const [peer, code] of [
    [identity("peer", "other"), "account_mismatch"],
    [identity("peer", "same", "other"), "workspace_mismatch"],
    [identity("peer"), undefined],
  ] as const) {
    const { request, send } = fixture(peer);
    for (const [path, method] of [
      ["account/billing", "GET"],
      ["web-publish/motion/a", "POST"],
    ] as const) {
      const url = ogsdDual + ogsdApi + "/" + path;
      const result = await request(url, method);
      expect(result.status).toBe(code ? 403 : 200);
      expect(result.headers.get("x-frame-options")).toBe("DENY");
      expect(result.headers.get("content-security-policy-report-only")).toContain(
        "default-src 'none'",
      );
      expect(await result.json()).toMatchObject(
        code
          ? { code }
          : {
              path:
                laneGame.service +
                (method === "GET"
                  ? "/motion-api/account/summary"
                  : "/cloud-api/web-publish/motion/a"),
            },
      );
    }
    expect(send.mock.calls.filter(([r]) => r.url.endsWith("/auth/me"))).toHaveLength(4);
  }
});

it("adds the lane preview alone to an existing frame directive", () => {
  expect(withGameOrigins("frame-src 'none'", undefined, undefined, laneGame.preview)).toBe(
    "frame-src " + laneGame.preview,
  );
});

it.each([false, true])("preserves the lane asset response with Game mount %s", async (ogsdGame) => {
  const cache = "public, max-age=31536000, immutable";
  const app = createGateway({
    ...options,
    mount: { ...mount, ogsdGame },
    fetch: async (request) =>
      new Response(request.headers.get("cookie") ?? "anonymous", {
        headers: { "cache-control": cache, "content-type": "application/javascript" },
      }),
  });
  const result = await app.request(ogsdOrigin + "/motion/_svc/editor-assets/chunk.js", {
    headers: access,
  });
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe(cache);
  expect(await result.text()).toBe("anonymous");
});

it.each([true, false])(
  "keeps the handoff flag (%s) on the verified billing read only",
  async (upgradeHandoffEnabled) => {
    const data = { billing: { plan: "free", balanceUsd: "0.50" }, upgradeHandoffEnabled };
    const { request, send } = fixture(undefined, () => Response.json(data));
    send.mockResolvedValueOnce(Response.json({ ...identity("owner"), ...data }));
    const summary = await request(ogsdApi + "/account/summary", "GET", gameOnly);
    expect(await summary.json()).toEqual({
      ...identity("owner"),
      activeWorkspace: { ...identity("owner").workspaces[0], role: "owner" },
    });
    expect(send).toHaveBeenCalledOnce();
    expect(await (await request(billing, "GET", gameOnly)).json()).toEqual(data);
  },
);

it("never retries non-GET identity requests", async () => {
  const { send } = fixture();
  send.mockResolvedValueOnce(new Response(null, { status: 502 }));
  const request = new Request(laneGame.service + "/auth/me", { method: "POST" });
  expect((await lookupIdentity(send, request)).status).toBe(502);
  expect(send).toHaveBeenCalledOnce();
});

it("stops identity backoff when the shared deadline aborts", async () => {
  const { send } = fixture();
  const controller = new AbortController();
  const body = new ReadableStream({
    cancel() {
      setTimeout(() => controller.abort(), 10);
    },
  });
  send.mockResolvedValueOnce(new Response(body, { status: 503 }));
  const request = new Request(laneGame.service + "/auth/me", { signal: controller.signal });
  await expect(lookupIdentity(send, request)).rejects.toMatchObject({ name: "AbortError" });
  expect(send).toHaveBeenCalledOnce();
});

it("retries the dual Motion check with the same signal and forwards billing once", async () => {
  const { request, send } = fixture();
  send
    .mockResolvedValueOnce(Response.json(identity("owner")))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  expect((await request(billing)).status).toBe(200);
  expect(send.mock.calls.map(([req]) => req.url)).toEqual([
    laneGame.service + "/auth/me",
    laneGame.motion + "/auth/me",
    laneGame.motion + "/auth/me",
    laneGame.service + "/motion-api/account/summary",
  ]);
  expect(send.mock.calls[1]?.[0].signal).toBe(send.mock.calls[2]?.[0].signal);
});

const asset = `${ogsdApi}/assets/${id}/versions/${publicationId}/file`;
const trailer = ogsdApi + "/games/g/trailer/";
const upload = ogsdApi + "/super-agent/uploads/u";
const raw = ogsdApi + "/super-agent/file-content?chatId=c&raw=1&path=";
const brand = ogsdApi + "/brand-kits/b/files/";
const cover = ogsdApi + "/games/external-cover/ext-arcade-1";
const chatZip = ogsdApi + "/super-agent/chats/" + id + "/export";
const job = ogsdApi + "/exports/j/";
const location = laneGame.storage + laneGame.bucket + "video.mp4?key=a%2Fb&v=1";
const modified = "Wed, 21 Oct 2015 07:28:00 GMT";
const bytes = new Uint8Array([0, 255]);
const mediaHeaders = {
  "cache-control": "public",
  "set-cookie": "om_session=other",
  "access-control-allow-origin": "*",
  refresh: "0",
  "content-security-policy": "default-src *",
  "last-modified": modified,
  etag: '"v1"',
};

function expectPrivate(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  for (const name of ["set-cookie", "access-control-allow-origin", "refresh"])
    expect(response.headers.has(name)).toBe(false);
}

it.each([
  [asset + "?download=&title=a%20b", "image/png", "motion"],
  [asset, "video/webm", "motion"],
  [asset, "audio/mpeg", "motion"],
  [asset, "model/gltf-binary", "motion"],
  [trailer + "video?run=r", "video/mp4", "cloud"],
  [trailer + "clips/part-1?run=r", "video/mp4", "cloud"],
  [upload, "application/pdf", "cloud"],
  [upload + "?download=1", "application/pdf", "cloud"],
  [upload, "application/octet-stream", "cloud"],
  [raw + "work%2Fhero.glb", "model/gltf-binary", "cloud"],
  [raw + "sprite.png", "image/png", "cloud"],
  [raw + "sprite.json", "application/json", "cloud"],
  [brand + "preview.mp4?v=1", "video/mp4", "motion"],
  [brand + "poster.png", "image/png", "motion"],
  [brand + "package.zip", "application/zip", "motion"],
  [cover, "image/webp", "cloud"],
  [play + signed + publication + "data.json", "application/json", "cloud"],
  [play + "assets/m.bin", "application/octet-stream", "cloud"],
  [play + "assets/font.woff2", "font/woff2", "cloud"],
  [play + "sound.ogg", "audio/ogg", "cloud"],
  [play + "sound.wav", "audio/wav", "cloud"],
  [raw + "report.pdf", "application/pdf", "cloud"],
  [raw + "x.obj", "model/obj", "cloud"],
])("streams %s as %s from Game", async (path, type, prefix) => {
  const { request, send } = fixture(
    undefined,
    () => new Response(bytes, { headers: { ...mediaHeaders, "content-type": type } }),
  );
  const response = await request(path, "GET", { ...access, "sec-fetch-dest": "empty" });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(type);
  expectPrivate(response);
  expect(await response.bytes()).toEqual(bytes);
  const input = send.mock.lastCall?.[0];
  expect(input?.url).toBe(laneGame.service + "/" + prefix + "-api" + path.slice(ogsdApi.length));
  expect(input?.headers.get("cookie")).toBe("om_session=owner");
  expect(input?.headers.has("authorization")).toBe(false);
  expect(input?.redirect).toBe("manual");
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([
  [play + "index.html?r=1&revision=2", "text/html"],
  [play + signed + "game.js", "application/javascript"],
  [play + "game.mjs", "text/javascript"],
  [play + "game.css", "text/css"],
  [play + "notes.md", "text/markdown"],
  [play + "shader.frag", "text/plain"],
  [raw + "index.html", "text/html"],
  [upload, "text/javascript"],
])("returns source bytes inertly for %s", async (path, type) => {
  const { request } = fixture(
    undefined,
    () => new Response("source", { headers: { "content-type": type + "; charset=utf-8" } }),
  );
  const response = await request(path, "GET", { ...access, "sec-fetch-dest": "empty" });
  expectPrivate(response);
  expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(await response.text()).toBe("source");
});

it("keeps asset metadata and download names on HEAD without returning bytes", async () => {
  const disposition = 'attachment; filename="art.png"';
  const { request, send } = fixture(
    undefined,
    () =>
      new Response(null, {
        headers: {
          ...mediaHeaders,
          "content-type": "image/png",
          "content-length": "12",
          "content-disposition": disposition,
        },
      }),
  );
  const result = await request(asset + "?download=", "HEAD");
  expect(result.status).toBe(200);
  expectPrivate(result);
  expect(result.headers.get("content-length")).toBe("12");
  expect(result.headers.get("content-disposition")).toBe(disposition);
  expect(result.body).toBeNull();
  expect(send.mock.lastCall?.[0].method).toBe("HEAD");
});

it.each([asset, trailer + "video?run=1", trailer + "clips/a", raw + "a.mp4"])(
  "forwards conditional and range requests only on the file hop for %s",
  async (path) => {
    const input = {
      range: "bytes=2-3",
      "if-range": '"v1"',
      "if-none-match": '"v0"',
      "if-modified-since": modified,
      "if-unmodified-since": modified,
    };
    const { request, send } = fixture(
      undefined,
      () =>
        new Response(bytes, {
          status: 206,
          headers: {
            ...mediaHeaders,
            "accept-ranges": "bytes",
            "content-range": "bytes 2-3/4",
            "content-type": "Video/MP4; codecs=avc1",
            "content-length": "2",
          },
        }),
    );
    const result = await request(path, "GET", { ...access, ...input });
    expect(result.status).toBe(206);
    expectPrivate(result);
    expect(await result.bytes()).toEqual(bytes);
    expect(result.headers.get("content-range")).toBe("bytes 2-3/4");
    expect(result.headers.get("content-type")).toBe("video/mp4");
    expect(result.headers.get("accept-ranges")).toBe("bytes");
    for (const [key, value] of Object.entries(input)) {
      expect(send.mock.calls[0]?.[0].headers.has(key)).toBe(false);
      expect(send.mock.lastCall?.[0].headers.get(key)).toBe(value);
    }
  },
);

function partialVideo(
  range: string,
  length: string | undefined,
  body: typeof bytes | ReadableStream<Uint8Array>,
) {
  const headers = new Headers({ "content-type": "video/mp4", "content-range": range });
  if (length !== undefined) headers.set("content-length", length);
  const { request } = fixture(undefined, () => new Response(body, { status: 206, headers }));
  return request(trailer + "video?run=r");
}

it.each([
  ["bytes 3-2/4", undefined],
  ["bytes 0-4/4", "5"],
  ["bytes 0-0/0", "1"],
  ["bytes 2-3/4", "1"],
  ["bytes 0-1/*", "3"],
  ["bytes 2-3/4", "2.0"],
  ["bytes 2-3/4", "2, 2"],
  ["bytes 9007199254740993-9007199254740992/*", undefined],
] as const)("cancels invalid partial responses for %s with length %s", async (range, length) => {
  const cancel = vi.fn<() => void>();
  const result = await partialVideo(range, length, new ReadableStream({ cancel }));
  expect(result.status).toBe(502);
  expect(result.headers.has("content-range")).toBe(false);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each([
  ["bytes 0-1/*", undefined],
  ["bytes 0-1/2", "2"],
  ["bytes 9007199254740992-9007199254740993/9007199254740994", "2"],
] as const)("streams valid partial responses for %s", async (range, length) => {
  const result = await partialVideo(range, length, bytes);
  expect(result.status).toBe(206);
  expect(result.headers.get("content-range")).toBe(range);
  expect(result.headers.get("content-length")).toBe(length ?? null);
  expect(await result.bytes()).toEqual(bytes);
});

it.each([304, 416])("preserves bodyless %i with validators and no cache", async (status) => {
  const { request } = fixture(
    undefined,
    () =>
      new Response(null, {
        status,
        headers: { ...mediaHeaders, ...(status === 416 && { "content-range": "bytes */4" }) },
      }),
  );
  const response = await request(asset);
  expect(response.status).toBe(status);
  expectPrivate(response);
  expect(response.headers.get("etag")).toBe('"v1"');
  expect(response.headers.get("last-modified")).toBe(modified);
  expect(response.headers.get("content-range")).toBe(status === 416 ? "bytes */4" : null);
  expect(response.body).toBeNull();
});

it.each(["view", "download"])(
  "only returns the approved storage Location for export %s",
  async (name) => {
    const { request, send } = fixture(
      undefined,
      () => new Response("discard", { status: 302, headers: { ...mediaHeaders, location } }),
    );
    const response = await request(job + name);
    expect(response.status).toBe(302);
    expectPrivate(response);
    expect(response.headers.get("location")).toBe(location);
    expect(response.body).toBeNull();
    expect(send.mock.lastCall?.[0].url).toBe(laneGame.service + "/motion-api/exports/j/" + name);
    expect(send).toHaveBeenCalledTimes(2);
  },
);

it.each([
  "relative",
  "//other.example/path",
  "https://other.example/path",
  location.replace("https:", "http:"),
  location.replace("://", "://user@"),
  location.replace(laneGame.storage, laneGame.storage + ".example"),
  location.replace(laneGame.storage, laneGame.storage + ":8443"),
  location.replace("video.mp4", "vid eo.mp4"),
  laneGame.storage + "/other/file",
  laneGame.storage + laneGame.bucket,
  location + "#part",
  location + "#",
  location + "\\suffix",
  location + ", https://other.example",
  laneGame.storage + laneGame.bucket + "../other",
])("rejects export redirects outside the storage contract (%s)", async (value) => {
  const { request } = fixture(
    undefined,
    () => new Response(null, { status: 302, headers: { location: value } }),
  );
  const response = await request(job + "download");
  expect(response.status).toBe(502);
  expect(response.headers.has("location")).toBe(false);
});

it.each([
  [asset, "text/html"],
  [asset, "application/octet-stream"],
  [asset, "image/png, text/html"],
  [cover, "video/mp4"],
  [cover, "image/svg+xml"],
  [cover, "text/html"],
  [chatZip, "application/json"],
  [chatZip, "application/octet-stream"],
  [brand + "poster.png", "image/jpeg"],
  [brand + "package.zip", "text/html"],
  [brand + "preview.mp4", "video/webm"],
  [trailer + "video", "video/webm"],
  [trailer + "clips/x", "image/png"],
  [upload, "multipart/mixed"],
  [raw + "x", "text/event-stream"],
  [play + "app.js", "text/html"],
  [play + "index.html", "application/javascript"],
  [play + "x.bin", "text/html"],
  [play + "x.jsx", "application/xml"],
  [play + "x.xml", "application/javascript"],
  [play + "x.ts", "application/zip"],
  [play + "movie.mp4", "image/png"],
  [raw + "x.glb", "text/html"],
  [raw + "x.png", "application/json"],
  [job + "view", "video/mp4"],
])("rejects wrong media for %s (%s)", async (path, type) => {
  const { request } = fixture(
    undefined,
    () => new Response("private", { headers: { "content-type": type } }),
  );
  const response = await request(path, "GET", { ...access, "sec-fetch-dest": "empty" });
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("private");
});

it.each([
  [asset, 200, {}],
  [asset, 204, {}],
  [asset, 304, { "content-type": "text/html" }],
  [asset, 206, { "content-type": "image/png" }],
  [asset, 416, { "content-range": "bytes 0-1/2" }],
  [asset, 302, { location }],
  [chatZip, 302, { location }],
  [chatZip, 206, { "content-type": "application/zip", "content-range": "bytes 0-1/4" }],
  [chatZip, 304, {}],
  [asset, 200, { "content-type": "image/png", location }],
  [job + "view", 302, {}],
  [job + "view", 307, { location }],
] as const)(
  "rejects broken file responses for %s with status %i",
  async (path, status, headers) => {
    const { request } = fixture(undefined, () => new Response(null, { status, headers }));
    expect((await request(path)).status).toBe(502);
  },
);

it("keeps private files behind Game authentication while external covers remain public", async () => {
  const { request, send } = fixture(
    undefined,
    () => new Response(bytes, { headers: { "content-type": "image/png" } }),
  );
  for (const path of [
    asset,
    upload,
    raw + "x",
    trailer + "video",
    job + "view",
    brand + "poster.png",
    play + "data.json",
  ])
    expect((await request(path, "GET", { "sec-fetch-dest": "empty" })).status).toBe(401);
  expect((await request(asset, "GET", { ...access, "sec-fetch-site": "cross-site" })).status).toBe(
    403,
  );
  expect(send).not.toHaveBeenCalled();
  expect((await request(cover, "GET", {})).status).toBe(200);
  expect(send.mock.lastCall?.[0].headers.has("cookie")).toBe(false);
});

it("rejects document and script use, malformed paths, ambiguous selectors and other methods before dispatch", async () => {
  const { request, send } = fixture();
  for (const dest of [
    "document",
    "iframe",
    "script",
    "worker",
    "style",
    "image",
    "empty, document",
    "",
  ]) {
    expect(
      (await request(play + "game.js", "GET", { ...access, "sec-fetch-dest": dest })).status,
    ).toBe(404);
  }
  for (const path of [
    asset.replace(id, "a"),
    asset.replace(publicationId, "v"),
    asset + "/more",
    trailer + "clips/a.mp4",
    trailer + "video/extra",
    cover + "/more",
    cover + "%20",
    cover + "%2fextra",
    cover.replace("ext-", ""),
    cover.replace("ext-", "%20ext-"),
    chatZip + "?download=1",
    chatZip + "/more",
    chatZip.replace(id, id.toUpperCase()),
    chatZip.replace(id, id + "%20"),
    chatZip.replace(id, id + "%2Fmore"),
    brand + "logo.png",
    job + "file",
    upload + "?format=raw",
    upload + "?download=1&download=1",
    upload + "?format=json&download=1",
    raw + "x&raw=1",
    raw + "x&raw=0",
    ogsdApi + "/super-agent/uploads/tickets",
    ogsdApi + "/super-agent/chats/c/export",
    play + ".hidden/a.js",
    play + "a%2Fb.js",
    play + "a//b.js",
    play + ".publication/bad/a.js",
    ogsdApi + "/games/locales/play/game.js",
    ogsdApi + "/model-catalog/search",
    ogsdDual + asset,
  ])
    expect((await request(path, "GET", { ...access, "sec-fetch-dest": "empty" })).status).toBe(404);
  for (const path of [
    upload,
    raw + "x",
    trailer + "video",
    trailer + "clips/a",
    job + "view",
    cover,
    brand + "poster.png",
    play + "game.js",
  ])
    expect((await request(path, "HEAD")).status).toBe(404);
  for (const path of [
    asset,
    upload,
    raw + "x",
    trailer + "video",
    brand + "package.zip",
    cover,
    job + "view",
    ogsdApi + "/games/model-preview-ticket",
    ogsdApi + "/model-catalog/open",
    ogsdApi + "/model-catalog/import",
  ])
    expect((await request(path, "POST")).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it("keeps the upstream status without sending an error page or storing a private response", async () => {
  for (const status of [403, 404, 416, 503]) {
    const { request } = fixture(
      undefined,
      () => new Response("error details", { status, headers: mediaHeaders }),
    );
    const response = await request(asset);
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await response.text()).not.toContain("error details");
  }
});

const sourceHeaders = { ...access, "sec-fetch-dest": "empty" };
const entry = play + "index.html";
const pinnedEntry = "/cloud-api/games/lantern-hop/play/.revision/v1%3A2/index.html";

it.each(["?r=4&revision=v1%3A2", "?revision=v1%3A2"])(
  "reads a pinned editor or package entry through one verified revision hop (%s)",
  async (query) => {
    const suffix = query.includes("r=4") ? "?r=4" : "";
    const redirect = pinnedEntry + suffix;
    const { request, send } = fixture(undefined, (input) =>
      input.url === laneGame.service + redirect
        ? new Response("<html>source</html>", { headers: { "content-type": "text/html" } })
        : new Response(null, { status: 302, headers: { location: redirect } }),
    );
    const response = await request(entry + query, "GET", sourceHeaders);
    expect(response.status).toBe(200);
    expectPrivate(response);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("<html>source</html>");
    const reads = send.mock.calls.slice(1).map(([input]) => input);
    expect(reads.map((input) => input.url)).toEqual([
      laneGame.service + entry.replace(ogsdApi, "/cloud-api") + query,
      laneGame.service + redirect,
    ]);
    for (const input of reads) {
      expect(input.headers.get("cookie")).toBe("om_session=owner");
      expect(input.redirect).toBe("manual");
      expect(input.method).toBe("GET");
    }
  },
);

it.each([
  ["scripts/game.js", "application/javascript"],
  ["styles/main.css", "text/css"],
  ["assets/level.json", "application/json"],
  ["openpaas-minigame/main.js", "text/javascript"],
  ["douyin-minigame/game.json", "application/json"],
  ["src/game.ts", "text/typescript"],
])("preserves the listed revision and package bytes for %s", async (name, media) => {
  const path = play + name + "?r=1&revision=v1%3A2";
  const { request, send } = fixture(
    undefined,
    () => new Response(bytes, { headers: { "content-type": media } }),
  );
  const response = await request(path, "GET", sourceHeaders);
  expect(response.status).toBe(200);
  expectPrivate(response);
  expect(await response.bytes()).toEqual(bytes);
  expect(send.mock.lastCall?.[0].url).toBe(laneGame.service + path.replace(ogsdApi, "/cloud-api"));
});

it.each([
  "https://other.example" + pinnedEntry,
  pinnedEntry.replace("lantern-hop", "other"),
  pinnedEntry.replace("v1%3A2", "v2"),
  pinnedEntry + "?extra=1",
  pinnedEntry.replace("index.html", "game.js"),
  pinnedEntry.replace("v1%3A2", "%2e%2e"),
])("rejects an unrelated play redirect to %s", async (redirect) => {
  const { request, send } = fixture(
    undefined,
    () => new Response(null, { status: 302, headers: { location: redirect } }),
  );
  const response = await request(entry + "?revision=v1%3A2", "GET", sourceHeaders);
  expect(response.status).toBe(502);
  expect(response.headers.has("location")).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
});

it("never relays a second redirect or a failed response as source", async () => {
  for (const status of [302, 403]) {
    const { request, send } = fixture(undefined, (input) =>
      input.url.endsWith(pinnedEntry) && status === 403
        ? new Response("private", { status })
        : new Response(null, { status: 302, headers: { location: pinnedEntry } }),
    );
    const response = await request(entry + "?revision=v1%3A2", "GET", sourceHeaders);
    expect(response.status).toBe(status === 302 ? 502 : 403);
    expect(await response.text()).not.toContain("private");
    expect(send).toHaveBeenCalledTimes(3);
  }
});

it("keeps play source behind authentication and rejects writes and malformed segments", async () => {
  const { request, send } = fixture();
  expect((await request(entry, "GET", { "sec-fetch-dest": "empty" })).status).toBe(401);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    expect((await request(entry, method, sourceHeaders)).status).toBe(404);
  for (const name of [
    "scripts/game.js.map",
    "%20index.html",
    "dir%20/index.html",
    "index.html%20",
    "a%252fb.js",
  ])
    expect((await request(play + name, "GET", sourceHeaders)).status).toBe(404);
  for (const name of ["../index.html", "%2e%2e/index.html", "%252e%252e/index.html"])
    expect(gameFullSiteRoute(play + name, mount)).toBe("invalid");
  expect(send).not.toHaveBeenCalled();
});

it("accepts authenticated source HEAD only for a pinned publication", async () => {
  const { request, send } = fixture(
    undefined,
    () => new Response(null, { headers: { "content-type": "text/html" } }),
  );
  expect((await request(entry, "HEAD", sourceHeaders)).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
  const response = await request(play + publication + "index.html", "HEAD", sourceHeaders);
  expect(response.status).toBe(200);
  expectPrivate(response);
  expect(response.body).toBeNull();
  expect(send.mock.lastCall?.[0].method).toBe("HEAD");
});

it("downloads a private chat ZIP through the Game cookie without SDK headers", async () => {
  const disposition = 'attachment; filename="chat.zip"';
  const { request, send } = fixture(
    undefined,
    () =>
      new Response(bytes, {
        headers: {
          ...mediaHeaders,
          "content-type": "application/zip",
          "content-length": "2",
          "content-disposition": disposition,
        },
      }),
  );
  expect((await request(chatZip, "GET", {})).status).toBe(401);
  expect(send).not.toHaveBeenCalled();
  const response = await request(chatZip, "GET", {
    cookie: access.cookie,
    "sec-fetch-site": "same-origin",
    "sec-fetch-dest": "document",
  });
  expect(response.status).toBe(200);
  expectPrivate(response);
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(response.headers.get("content-length")).toBe("2");
  expect(response.headers.get("content-disposition")).toBe(disposition);
  expect(await response.bytes()).toEqual(bytes);
  expect(send.mock.calls.map(([input]) => input.url)).toEqual([
    laneGame.service + "/auth/me",
    laneGame.service + "/cloud-api/super-agent/chats/" + id + "/export",
  ]);
  expect(send.mock.lastCall?.[0].headers.get("cookie")).toBe("om_session=owner");
});

it.each(["webp", "avif", "png", "jpeg", "gif"])(
  "serves public external %s covers",
  async (format) => {
    const type = "image/" + format;
    const { request, send } = fixture(
      undefined,
      () => new Response(bytes, { headers: { "content-type": type } }),
    );
    const response = await request(cover, "GET", { "sec-fetch-dest": "image" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(type);
    expect(await response.bytes()).toEqual(bytes);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.lastCall?.[0].url).toBe(
      laneGame.service + cover.replace(ogsdApi, "/cloud-api"),
    );
    expect(send.mock.lastCall?.[0].headers.has("cookie")).toBe(false);
  },
);

it("leaves a missing external cover at 404 after consulting Game", async () => {
  const { request, send } = fixture(undefined, () => new Response(null, { status: 404 }));
  expect((await request(cover, "GET", {})).status).toBe(404);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([chatZip, cover])("only dispatches GET on %s", async (path) => {
  const { request, send } = fixture();
  for (const method of ["HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    expect((await request(path, method)).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ["my game.js", "application/javascript"],
  ["目录 一/小游戏.ts", "text/typescript"],
  ["组件/按钮 (2).jsx", "application/javascript"],
  ["component.jsx", "application/javascript"],
  ["scene.xml", "application/xml"],
  ["100% ready/file+name.yml", "application/x-yaml"],
  ["scenes/café & 水.xml", "application/xml"],
  ["meta/⭐️.yaml", "application/yaml"],
  ["src/main.tsx", "application/typescript"],
  ["shaders/main.wgsl", "application/octet-stream"],
  ["a".repeat(237) + ".js", "text/javascript"],
])("reads the encoded Game filename %s with its shelf MIME %s", async (name, type) => {
  const file = name.split("/").map(encodeURIComponent).join("/");
  const path = play + file + "?r=5&revision=a%3A1";
  const { request, send } = fixture(
    undefined,
    () => new Response(bytes, { headers: { "content-type": type + "; charset=utf-8" } }),
  );
  expect(gameFullSiteRoute(path, mount)).toBe("studio");
  const response = await request(path, "GET", sourceHeaders);
  expect(response.status).toBe(200);
  expectPrivate(response);
  expect(response.headers.get("content-type")).toBe(
    type === "application/octet-stream" ? type : "text/plain; charset=utf-8",
  );
  expect(await response.bytes()).toEqual(bytes);
  expect(send.mock.lastCall?.[0].url).toBe(laneGame.service + path.replace(ogsdApi, "/cloud-api"));
});

it("rejects ambiguous Game filename segments without forwarding", async () => {
  const { request, send } = fixture();
  for (const path of [
    "x%00y.js",
    "x%0Ay.js",
    "x%7Fy.js",
    "x%C2%85y.js",
    "a%3Ab.js",
    "x%2Fy.js",
    "x%5Cy.js",
    "%252e%252e/x.js",
    "x%252Fy.js",
    "x%23y.js",
    "x%3Fy.js",
    "a/%20b.js",
    "a%E3%80%80/b.js",
    "%FF.js",
    "%E0%A4.js",
    "%2ehidden/a.js",
    "a".repeat(238) + ".js",
    "~t/bad%20token/index.html",
  ])
    expect((await request(play + path, "GET", sourceHeaders)).status).toBe(404);
  for (const dest of ["document", "iframe", "script", "worker"])
    expect(
      (await request(play + "my%20game.jsx", "GET", { ...access, "sec-fetch-dest": dest })).status,
    ).toBe(404);
  expect(send).not.toHaveBeenCalled();
});

it("keeps new Game filenames private even for raster fetches", async () => {
  const { request, send } = fixture(
    undefined,
    () => new Response(bytes, { headers: { "content-type": "image/png" } }),
  );
  const path = play + "my%20sprite.png";
  expect((await request(path, "GET", { "sec-fetch-dest": "empty" })).status).toBe(401);
  expect((await request(path, "GET", { "sec-fetch-dest": "image" })).status).toBe(404);
  expect(send).not.toHaveBeenCalled();
  const response = await request(path, "GET", sourceHeaders);
  expect(response.status).toBe(200);
  expect(await response.bytes()).toEqual(bytes);
});
