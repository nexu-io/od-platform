import { once } from "node:events";
import type { IncomingMessage, RequestListener } from "node:http";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { productionOrigin, productionGameShell } from "../../../registry/production-site.ts";
import { readProductionSite } from "./env.ts";
import { client, direct, productionFixture } from "../../../scripts/lib/production-site-fixture.ts";

afterEach(() => vi.unstubAllEnvs());
const xff = (value: string) => ({ "x-forwarded-for": value, "x-real-ip": "forged" });
const upgrade = { connection: "Upgrade", upgrade: "websocket" };
const internal = { host: "127.0.0.1:8787", "x-forwarded-for": "" };
const onlySite = { forward: true, motion: false, game: false };
const both = { ...onlySite, motion: true, game: true };
const discovery = [
  "/.well-known/oauth-authorization-server/motion/_svc",
  "/.well-known/oauth-protected-resource/motion/_svc/mcp",
];

it.each(["", "test", "staging", "prod"])(
  "leaves %s on its original listener when unconfigured",
  (env) => {
    vi.stubEnv("OD_DEPLOYMENT_ENV", env);
    expect(readProductionSite()).toBeUndefined();
    for (const name of ["OD_PROD_FULL_SITE", "OD_PROD_MOTION_MOUNT", "OD_PROD_GAME_MOUNT"])
      vi.stubEnv(name, "0");
    expect(readProductionSite()).toBeUndefined();
    vi.stubEnv("OD_PROD_FULL_SITE", "1");
    expect(readProductionSite).toThrow(/prod|proxy|CIDR|Motion/i);
  },
);
it.each([
  ["OD_PROD_GAME_MOUNT", "true"],
  ["OD_PROD_PROXY_CHAIN", "0.0.0.0/0"],
  ["OD_PROD_PROXY_CHAIN", direct + ";"],
  ["OD_GAME_FULL_SITE_URL", productionOrigin],
  ["OD_EXIT_ORIGIN", productionOrigin],
])("rejects incompatible %s=%s", (key, value) => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", "1");
  vi.stubEnv(key, value);
  expect(readProductionSite).toThrow(/prod|proxy|CIDR|Motion/i);
});

it("requires a proxy chain when forwarding even if the variable is present but empty", () => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  vi.stubEnv("OD_PROD_FULL_SITE", "1");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", "");
  expect(readProductionSite).toThrow(
    "OD_PROD_PROXY_CHAIN requires one CIDR list per trusted proxy",
  );
});

it("keeps full-site HTTP and upgrade traffic flowing while readiness is withdrawn", async () => {
  using fixture = await productionFixture(onlySite, {
    deployment: "prod",
    registry: { products: [] },
    isShuttingDown: () => true,
  });
  fixture.upstreamServer.on("upgrade", (_, socket) =>
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"),
  );
  expect((await fixture.read("/readyz")).status).toBe(503);
  expect((await fixture.read("/healthz", internal)).status).toBe(200);
  expect((await fixture.read("/")).status).toBe(200);
  expect((await fixture.read("/", upgrade)).status).toBe(403);
  fixture.drain();
  expect((await fixture.read("/")).status).toBe(503);
  expect((await fixture.read("/", upgrade)).status).toBe(503);
});

it("forwards public health pages while preserving direct probes and readiness", async () => {
  using fixture = await productionFixture(both, undefined, (req, res) => {
    res.writeHead(req.url === "/healthz" ? 404 : 200, { "content-type": "text/html" }).end(req.url);
  });
  const { read } = fixture;
  for (const path of ["/healthz", "/motion/_shell/healthz"]) {
    const response = await read(path);
    expect(response.status).toBe(path === "/healthz" ? 404 : 200);
    expect(response.body).toBe(path);
    expect((await read(path + "?q=1")).body).toBe(path + "?q=1");
    expect((await read(path, { host: "wrong.example" })).status).toBe(400);
    expect((await read(path, xff("invalid"))).status).toBe(400);
    expect((await read(path, upgrade)).status).toBe(400);
  }
  expect((await read("/readyz")).body).toBe('{"ok":true}');
  fixture.drain();
  expect((await read("/healthz")).status).toBe(503);
  expect((await read("/healthz", internal)).status).toBe(200);
  expect((await read("/readyz", internal)).status).toBe(503);
});

const flags = [false, true];
it.each(
  flags.flatMap((forward) =>
    flags.flatMap((motion) => flags.map((game) => ({ forward, motion, game }))),
  ),
)("keeps independent ownership and drain semantics for %j", async (settings) => {
  using fixture = await productionFixture(settings);
  const { read, upstreamServer } = fixture;
  upstreamServer.on("upgrade", (_, socket) =>
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"),
  );
  const legacy = settings.forward ? 200 : 404;
  const ws = settings.forward ? 403 : 400;
  for (const path of [
    "/",
    "/explore",
    "/game/app",
    "/studios/motion",
    "/motion-api",
    "/auth/callback?state=a+b",
    "/cloud-api",
    "/mcp",
    "/pay",
    "/assets/main.js",
    "/api/games",
    "/motionx",
    "/studios/games",
    "/studios/game/text-to-video?model=a%2Fb&tag=x&tag=y",
    "/studios/game/image-to-video",
    "/studios/game/other/deep",
    "/auth/upgrade-handoff?targetPath=/pricing",
    discovery[1] + "/extra",
  ]) {
    const response = await read(path);
    expect(response.status).toBe(legacy);
    expect(response.body).toBe(settings.forward ? path : "");
  }
  for (const path of ["/cloud-api/games", "/cloud-api/games/external-feed"]) {
    expect((await read(path)).body).toBe(settings.forward ? path : "");
    expect((await read(path, {}, "HEAD")).status).toBe(legacy);
  }
  for (const path of [
    "/motion",
    "/motion/_svc/auth/login",
    "/motion/_shell/assets/a.js",
    ...discovery,
  ]) {
    expect((await read(path)).status).toBe(settings.motion ? 503 : legacy);
    expect((await read(path, upgrade)).status).toBe(settings.motion ? 400 : ws);
  }
  for (const path of [
    "/studios/game",
    "/studios/game/explore",
    "/studios/game/editor/a",
    "/studios/game/play/one",
  ]) {
    expect((await read(path)).status).toBe(settings.game ? 503 : legacy);
    expect((await read(path, { accept: "application/json" })).status).toBe(legacy);
    expect((await read(path, {}, "POST")).status).toBe(legacy);
    expect((await read(path, upgrade)).status).toBe(ws);
  }
  for (const path of [
    "/api/game/games",
    "/api/game/account/billing",
    productionGameShell + "/assets/a.js",
  ]) {
    const response = await read(path);
    expect(response.status).toBe(settings.game ? 503 : legacy);
    expect(response.body).toBe(!settings.game && settings.forward ? path : "");
    expect((await read(path, upgrade)).status).toBe(settings.game ? 400 : ws);
  }
  for (const path of ["/healthz", "/readyz"]) {
    const probe = await read(path, internal);
    expect(probe.body).toBe('{"ok":true}');
    expect(probe.headers["x-original"]).toBeUndefined();
    expect((await read(path, upgrade)).status).toBe(400);
  }
  fixture.drain();
  expect((await read("/readyz")).status).toBe(503);
  expect((await read("/healthz", internal)).status).toBe(200);
  expect((await read("/", upgrade)).status).toBe(503);
  expect((await read("/")).status).toBe(settings.forward ? 503 : 404);
});
it("applies the same canonical ownership before HTTP and upgrades", async () => {
  using fixture = await productionFixture(both);
  for (const path of [
    "/mo%74ion",
    "/motion%252f_svc",
    "/Studios/Game/app",
    "/studios/game/Explore",
    "/studios/game/editor/a%2Fb",
    "/studios/game/editor/a%20",
    "/studios/game/play/%61",
    "/studios//game",
    "/studios/game/../other",
    "/api/x/../game/games",
    "/api%2fgame",
    "/api/game/games/g/play/%2e%2e/cover.webp",
    "/api/game/games/g/play/themes%252foriginal.webp",
    "/ready%7a",
    "/MOTION/_SHELL/a",
  ]) {
    for (const headers of [{}, upgrade])
      expect((await fixture.read(path, headers)).status).toBe(400);
  }
  expect((await fixture.read("/", { host: "preview.invalid" })).status).toBe(400);
});
it("trusts the exact socket and right-hand proxy hops, never forwarding unknown clients", async () => {
  const send = vi.fn<RequestListener>((req, res) => res.end(req.headers["x-real-ip"]));
  using fixture = await productionFixture(onlySite, undefined, send, direct + ";10.0.0.0/24");

  for (const invalid of [
    "",
    client,
    client + ", 10.1.0.1",
    "unknown, 10.0.0.1",
    "::, 10.0.0.1",
    "0.0.0.0, 10.0.0.1",
    "10.0.0.2,10.0.0.1",
  ]) {
    expect((await fixture.read("/", xff(invalid))).status).toBe(400);
    expect((await fixture.read("/", { ...upgrade, ...xff(invalid) })).status).toBe(400);
  }
  using untrusted = await productionFixture(onlySite, undefined, send, "10.0.0.0/24");
  expect((await untrusted.read("/")).status).toBe(400);
  expect(
    (await fixture.read("/", { ...xff(client + ", 10.0.0.1"), "cf-connecting-ip": "192.0.2.1" }))
      .status,
  ).toBe(400);
  expect(send).not.toHaveBeenCalled();
  expect((await fixture.read("/", xff("forged, ::ffff:" + client + ", 10.0.0.1"))).body).toBe(
    client,
  );
  expect((await fixture.read("/", xff("2001:db8::0001, 10.0.0.1"))).body).toBe("2001:db8::1");
});
it("preserves origin redirects, cookies, ranges and encoded bytes and never retries writes", async () => {
  const data = gzipSync("compressed");
  const send = vi.fn<RequestListener>((req, res) => {
    if (req.method === "POST") return req.socket.destroy();
    res
      .writeHead(302, {
        Location: "/explore",
        "Set-Cookie": ["om_session=ok; Path=/", "other=x", "omm_session=bad"],
        "Content-Encoding": "gzip",
      })
      .end(data);
  });
  using fixture = await productionFixture(both, undefined, send);
  const result = await fixture.read("/", {
    cookie: "omm_session=a; om_session=b",
    range: "bytes=2-5",
    "x-forwarded-proto": "http",
  });
  expect(result.status).toBe(302);
  expect(result.headers.location).toBe("/explore");
  expect(result.headers["set-cookie"]).toEqual(["om_session=ok; Path=/", "other=x"]);
  expect(result.data).toEqual(data);
  expect(send.mock.calls[0]?.[0].headers).toMatchObject({
    host: new URL(productionOrigin).host,
    cookie: "om_session=b",
    range: "bytes=2-5",
    "x-forwarded-proto": "https",
    "x-real-ip": client,
    "x-forwarded-for": client,
  });
  expect((await fixture.read("/cloud-api", {}, "POST")).status).toBe(502);
  expect(send).toHaveBeenCalledTimes(2);
});
it("passes a WebSocket handshake and early bytes through the production listener", async () => {
  using fixture = await productionFixture(both);
  fixture.upstreamServer.on("upgrade", (_, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\nearly",
    );
    socket.on("end", () => socket.end());
  });
  const request = fixture.start("/cloud-api/ws", upgrade);
  const reply = once(request, "upgrade");
  request.end();
  const [, socket, head] = await reply;
  expect(head.toString()).toBe("early");
  socket.destroy();
});

it("streams upload bytes and SSE before either side finishes", async () => {
  const arrived = Promise.withResolvers<string>();
  using fixture = await productionFixture(both, undefined, (req, res) => {
    req.once("data", (chunk: Buffer) => {
      arrived.resolve(chunk.toString());
      res.writeHead(200, { "content-type": "text/event-stream" }).write("data: first\n\n");
    });
    req.once("end", () => res.end("data: last\n\n"));
  });
  const upload = fixture.start("/cloud-api/stream", {}, "POST");
  const response = once(upload, "response") as Promise<[IncomingMessage]>;
  upload.write("first");
  expect(await arrived.promise).toBe("first");
  const [res] = await response;
  res.setEncoding("utf8");
  expect(await once(res, "data")).toEqual(["data: first\n\n"]);
  const next = once(res, "data");
  upload.end("last");
  expect(await next).toEqual(["data: last\n\n"]);
});

it.each(flags)(
  "forwards original Game media targets with both Game and full-site enabled and Motion %s",
  async (motion) => {
    const targets = new Map([
      ["/motion-api/brand-kits/catalog/b/showcase?v=1", "text/html"],
      ["/motion-api/brand-kits/catalog/b/style-cover.svg?v=2", "image/svg+xml"],
      ["/motion-api/assets/a/versions/v/file?title=x%20y", "image/png"],
      ["/cloud-api/super-agent/uploads/u", "image/jpeg"],
    ]);
    const seen: string[] = [];
    using fixture = await productionFixture({ ...both, motion }, undefined, (req, res) => {
      const target = req.url ?? "";
      seen.push(target);
      res
        .writeHead(200, { "content-type": targets.get(target) ?? "unknown" })
        .end(req.headers.cookie);
    });
    for (const [path, type] of targets) {
      const response = await fixture.read(path, { cookie: "om_session=game; omm_session=motion" });
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toBe(type);
      expect(response.body).toBe("om_session=game");
    }
    expect(seen).toEqual([...targets.keys()]);
  },
);
