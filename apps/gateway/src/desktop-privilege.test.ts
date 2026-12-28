import { createGateway } from "./app.ts";
import { gzipSync } from "node:zlib";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import {
  client,
  productionFixture,
  studioSite,
} from "../../../scripts/lib/production-site-fixture.ts";
import { productionOrigin } from "../../../registry/production-site.ts";
import { desktopPages } from "./desktop-privilege.ts";

const path = "/create/text-to-image";
const body = "<html>workspace</html>";
const shell = "x-od-studio-shell";
const name = "x-od-desktop-privilege";
const flags = { forward: true, motion: false, game: false };
const edge = { "x-forwarded-for": client + ", 172.64.32.10", "cf-connecting-ip": client };
const navigation = {
  ...edge,
  "user-agent": "Chrome/150.0 OpenDesign/1.0.0-beta.4 Electron/46.0.0-beta.7 Safari/537.36",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
};
const html = {
  [shell]: "v1",
  "content-type": "text/html; charset=utf-8",
  "content-length": String(body.length),
};

function relay(handler: Parameters<typeof productionFixture>[2]) {
  return productionFixture(flags, undefined, handler, studioSite.proxyChain);
}

afterEach(() => vi.unstubAllEnvs());

function serve(_: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, html).end(body);
}

function enable() {
  vi.stubEnv("OD_DESKTOP_PRIVILEGE", "1");
}

it.each([undefined, "0", "1"])(
  "strips reserved fields while preserving ordinary HTTP semantics (%s)",
  async (value) => {
    vi.stubEnv("OD_DESKTOP_PRIVILEGE", value);
    const ordinary = {
      "cache-control": "private",
      "accept-encoding": "gzip",
      "if-none-match": "old",
    };
    const original = { ...ordinary, [name]: "untrusted", [shell]: "v1" };
    using site = await relay((req, res) => {
      expect(req.headers).toMatchObject(ordinary);
      expect(req.headers[name] ?? req.headers[shell]).toBeUndefined();
      res
        .writeHead(req.url === path ? 200 : 302, {
          ...html,
          [name]: "studio-v1",
          "cache-control": "private",
          "cdn-cache-control": "public",
          etag: "old",
          "last-modified": "yesterday",
          ...(req.url !== path && { location: path }),
        })
        .end(body);
    });
    for (const url of [path, "/login"]) {
      const reply = await site.read(url, { ...navigation, ...original });
      expect(reply.status).toBe(url === path ? 200 : 302);
      expect(reply.data).toEqual(Buffer.from(body));
      expect(reply.headers[name] ?? reply.headers[shell]).toBeUndefined();
      expect(reply.headers).toMatchObject({
        "cache-control": "private",
        "cdn-cache-control": "public",
        etag: "old",
        "last-modified": "yesterday",
        ...(url !== path && { location: path }),
      });
    }
  },
);

it("keeps ordinary navigations and mixed versions unmarked", async () => {
  for (const enabled of ["0", "1"]) {
    vi.stubEnv("OD_DESKTOP_PRIVILEGE", enabled);
    using site = await relay((req, res) =>
      res
        .writeHead(200, {
          "content-type": "text/html",
          "cache-control": "private",
          ...(req.url === path && { [shell]: "v1" }),
        })
        .end(body),
    );
    for (const agent of [
      "Chrome/120",
      "Electron/46.0.0",
      "OpenDesign/1.0.0",
      "",
      navigation["user-agent"],
    ]) {
      const target = agent === navigation["user-agent"] && enabled === "1" ? "/" : path;
      const reply = await site.read(target, { ...navigation, "user-agent": agent });
      expect(reply.headers[name] ?? reply.headers[shell]).toBeUndefined();
      expect(reply.headers["cache-control"]).toBe("private");
      expect(reply.body).toBe(body);
    }
  }
});

it("issues one fresh marker for a declared shell without changing request negotiation", async () => {
  enable();
  const seen: IncomingMessage["headers"][] = [];
  using site = await relay((req, res) => {
    seen.push(req.headers);
    res
      .writeHead(200, {
        ...html,
        "cache-control": "public",
        "cdn-cache-control": "public",
        "cloudflare-cdn-cache-control": "public",
        "surrogate-control": "max-age=60",
        etag: "old",
        expires: "tomorrow",
        "last-modified": "old",
      })
      .end(body);
  });
  const req = site.start(path, {
    ...navigation,
    "accept-encoding": "br",
    "cache-control": "no-cache",
  });
  const received = once(req, "response");
  req.end();
  const [reply] = (await received) as [IncomingMessage];
  reply.resume();
  expect(seen).toMatchObject([{ "accept-encoding": "br", "cache-control": "no-cache" }]);
  expect(reply.headersDistinct[shell]).toBeUndefined();
  expect(reply.headersDistinct[name]).toEqual(["studio-v1"]);
  expect(reply.headers["cache-control"]).toBe("no-store");
  for (const key of [
    "cdn-cache-control",
    "cloudflare-cdn-cache-control",
    "surrogate-control",
    "etag",
    "last-modified",
    "expires",
  ])
    expect(reply.headers[key]).toBeUndefined();
  expect((await site.read(path, edge)).headers[name]).toBeUndefined();
});

it.each([name, shell, "user-agent", "accept", "sec-fetch-mode", "sec-fetch-dest"])(
  "rejects duplicate %s request fields",
  async (field) => {
    enable();
    const seen: string[][] = [];
    using site = await relay((req, res) => {
      seen.push(req.headersDistinct[name] ?? req.headersDistinct[shell] ?? []);
      res.writeHead(200, html).end(body);
    });
    const req = site.start(path, navigation);
    const value = String(req.getHeader(field) ?? "studio-v1");
    req.setHeader(field, [value, value]);
    const received = once(req, "response");
    req.end();
    const [reply] = (await received) as [IncomingMessage];
    reply.resume();
    expect(seen).toEqual([[]]);
    expect(reply.headersDistinct[name]).toBeUndefined();
  },
);

it.each([
  { [name]: "studio-v1" },
  { [name]: ["first", "second, studio-v1"], "X-OD-Desktop-Privilege": "third" },
  { [shell]: ["v1", "v1"] },
  { [shell]: "v1, v1" },
  { [shell]: "V1" },
  { connection: shell },
  { age: "0" },
  { "cache-status": "proxy; hit" },
  { "cf-cache-status": "HIT" },
  { "x-cache": "HIT" },
  { "x-cache-hits": "1" },
  { warning: "110 proxy stale" },
])("withholds a marker on ambiguous provenance %j", async (extra) => {
  enable();
  using site = await relay((_, res) => res.writeHead(200, { ...html, ...extra }).end(body));
  const reply = await site.read(path, navigation);
  expect(reply.body).toBe(body);
  expect(reply.headers[name]).toBeUndefined();
});

it("does not promote an edge fallback or a direct relay", async () => {
  enable();
  using site = await relay(serve);
  const fallback = await site.read(path, { ...navigation, "cf-connecting-ip": "192.0.2.2" });
  expect(fallback.status).toBe(200);
  expect(fallback.headers[name]).toBeUndefined();
  using direct = await productionFixture(flags, undefined, serve);
  expect(
    (await direct.read(path, { ...navigation, "x-forwarded-for": client })).headers[name],
  ).toBeUndefined();
});

it.each(["", "/studio"])("allows only the homepage and 18 catalog paths under '%s'", (prefix) => {
  const origin = prefix ? studioSite.publicOrigin : productionOrigin;
  const pages = desktopPages(
    {
      OD_PROD_FULL_SITE: "1",
      OD_DEPLOYMENT_ENV: "prod",
      OD_DESKTOP_PRIVILEGE: "1",
    },
    prefix ? origin : undefined,
  );
  const images = ["text-to-image", "image-edit", "remove-background", "image-blend", "relight"];
  const videos = ["text-to-video", "image-to-video", "video-camera-control", "video-multi-shot"];
  const expected = new Set([prefix + "/"]);
  for (const scene of [...images, ...videos]) expected.add(prefix + "/create/" + scene);
  for (const scene of images) expected.add(prefix + "/design/" + scene);
  for (const scene of videos) expected.add(prefix + "/cinema/" + scene);
  expect(pages).toEqual(expected);
});

it("keeps the body streaming and accepts localized and compressed declarations", async () => {
  enable();
  const data = gzipSync(body);
  let finish: () => void;
  using site = await relay((req, res) => {
    if (req.url === path) {
      res.writeHead(200, { [shell]: "v1", "content-type": "text/html" });
      finish = () => res.end("x".repeat(1024 * 1024 + 1));
      res.write("first");
    } else
      res
        .writeHead(200, { ...html, "content-length": data.length, "content-encoding": "gzip" })
        .end(data);
  });
  const req = site.start(path, navigation);
  const received = once(req, "response");
  req.end();
  const [reply] = (await received) as [IncomingMessage];
  expect(reply.headers[name]).toBe("studio-v1");
  expect(String((await once(reply, "data"))[0])).toBe("first");
  const ended = once(reply, "end");
  finish!();
  await ended;
  for (const url of [
    "/",
    "/?utm_source=desktop&utm_term=one",
    path + "?tab=library",
    "/design/relight",
    "/cinema/image-to-video",
  ]) {
    const result = await site.read(url, {
      ...navigation,
      "accept-encoding": "gzip",
      "accept-language": "zh-CN",
    });
    expect(result.headers[name]).toBe("studio-v1");
    expect(result.headers["content-encoding"]).toBe("gzip");
    expect(result.data).toEqual(data);
  }
});

it("withholds privilege outside an exact work page navigation", async () => {
  enable();
  using site = await relay(serve);
  for (const url of [
    "/?project=a",
    "/?session=a",
    "/?page=game",
    "/?embed=1",
    "/?tab=library",
    "/?unknown",
    "/?utm_source=a&utm_source=b",
    path + "?next=/editor",
    path + "?tab=library&project=a",
    path + "?%74ab=library",
    path + "?utm_content=a?x",
    "/media",
    "/assets",
    "/sound",
    "/editor",
    "/project",
    "/design/text-to-video",
    "/cinema/text-to-image",
    "/create/not-a-scene",
    "/create/text-to-image/extra",
    "/create/%74ext-to-image",
    "/create/Text-to-image",
    "/studio" + path,
    "/share?next=" + path,
    "/login",
    "/auth/callback",
    "/oauth/authorize",
    "/share/a",
    "/preview/a",
    "/play/a",
    "/editor/other",
    path + "/",
    path + "?download",
    path + "?raw",
    path + "#preview",
    "/studio/media",
  ]) {
    expect((await site.read(url, navigation)).headers[name]).toBeUndefined();
  }
  for (const [key, value] of [
    [shell, "v1"],
    [name, "studio-v1"],
    [name, "studio-v1, studio-v1"],
    ["if-match", "*"],
    ["if-unmodified-since", "old"],
    ["if-none-match", "*"],
    ["if-modified-since", "old"],
    ["if-range", "old"],
    ["cache-control", "only-if-cached"],
    ["sec-fetch-dest", "iframe"],
    ["sec-fetch-dest", "script"],
    ["sec-fetch-mode", "cors"],
    ["accept", "application/json"],
    ["accept", "text/html;q=0"],
    ["connection", "sec-fetch-mode"],
    ["range", "bytes=0-1"],
    ["service-worker-navigation-preload", "true"],
    ["purpose", "prefetch"],
    ["sec-purpose", "prefetch;prerender"],
  ] as const) {
    expect((await site.read(path, { ...navigation, [key]: value })).headers[name]).toBeUndefined();
  }
  for (const method of ["POST", "HEAD"])
    expect((await site.read(path, navigation, method)).headers[name]).toBeUndefined();
});

it("rejects redirects, errors, ambiguous HTML, downloads and empty bodies", async () => {
  enable();
  let status = 200;
  let extra: Record<string, string | string[]> = {};
  let content = body;
  using site = await relay((_, res) => res.writeHead(status, { ...html, ...extra }).end(content));
  const check = async () =>
    expect((await site.read(path, navigation)).headers[name]).toBeUndefined();
  for (status of [206, 301, 302, 303, 304, 307, 308, 401, 404, 500]) await check();
  status = 200;
  for (extra of [
    { "content-type": "application/json" },
    { connection: "content-type" },
    { connection: "content-length" },
    { "content-type": ["text/html", "text/html"] },
    { "content-type": "text/html, text/plain" },
    { "content-disposition": "attachment" },

    { "content-range": "bytes 0-21/50" },
    { location: "/login" },
    { refresh: "0;url=/login" },
  ])
    await check();
  extra = { "content-length": "0" };
  content = "";
  await check();
});

it("rejects invalid switches and unsupported deployments", () => {
  const env = { OD_PROD_FULL_SITE: "1", OD_DEPLOYMENT_ENV: "prod", OD_DESKTOP_PRIVILEGE: "1" };
  for (const change of [
    { OD_DESKTOP_PRIVILEGE: "true" },
    { OD_PROD_FULL_SITE: "0" },
    { OD_PROD_GAME_MOUNT: "1" },
    { OD_PROD_MOTION_MOUNT: "1" },
    { OD_DEPLOYMENT_ENV: "test" },
  ])
    expect(() => desktopPages({ ...env, ...change })).toThrow("OD_DESKTOP_PRIVILEGE");
});

it.each(["0", "1"])("strips both sides of a WebSocket upgrade (%s)", async (value) => {
  vi.stubEnv("OD_DESKTOP_PRIVILEGE", value);
  using site = await relay(undefined);
  const seen: string[][] = [];
  site.upstreamServer.on("upgrade", (incoming, socket) => {
    seen.push(incoming.headersDistinct[name] ?? incoming.headersDistinct[shell] ?? []);
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Connection: Upgrade",
        "Upgrade: websocket",
        "X-OD-Desktop-Privilege: studio-v1",
        name + ": duplicate",
        shell + ": v1",
        "",
        "",
      ].join("\r\n"),
    );
    socket.on("end", () => socket.end());
  });
  const request = site.start(path, {
    ...navigation,
    connection: "Upgrade",
    upgrade: "websocket",
    [name]: "fake",
    [shell]: "fake",
  });
  const received = once(request, "upgrade");
  request.end();
  const [reply, socket] = await received;
  socket.destroy();
  expect(seen).toEqual([[]]);
  expect(reply.headersDistinct[name] ?? reply.headersDistinct[shell]).toBeUndefined();
});

it("also strips reserved fields on the product API proxy", async () => {
  const headers = { [name]: "studio-v1", [shell]: "v1" };
  const app = createGateway({
    registry: { products: [{ name: "game", serviceUrl: "http://game.internal:3000" }] },
    fetch: async (req) => {
      expect(req.headers.has(name) || req.headers.has(shell)).toBe(false);
      return new Response(body, { headers });
    },
  });
  const reply = await app.request("/api/game/items", { headers });
  expect(await reply.text()).toBe(body);
  expect(reply.headers.has(name) || reply.headers.has(shell)).toBe(false);
});
