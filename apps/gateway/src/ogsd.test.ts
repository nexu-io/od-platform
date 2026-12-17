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
