import { createHash } from "node:crypto";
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
const home = "<html>home</html>";
const homeDigest = createHash("sha256").update(home).digest("hex");
const root = productionOrigin + "/";
const body = "<html>workspace</html>";
const digest = createHash("sha256").update(body).digest("hex");
const page = [root, homeDigest, digest].join(",");
const name = "x-od-desktop-privilege";
const flags = { forward: true, motion: false, game: false };
const edge = { "x-forwarded-for": client + ", 172.64.32.10", "cf-connecting-ip": client };
const navigation = { ...edge, "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
const html = { "content-type": "text/html; charset=utf-8", "content-length": String(body.length) };

function relay(handler: Parameters<typeof productionFixture>[2]) {
  return productionFixture(flags, undefined, handler, studioSite.proxyChain);
}

afterEach(() => vi.unstubAllEnvs());

function serve(_: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, html).end(body);
}

function enable() {
  vi.stubEnv("OD_DESKTOP_PRIVILEGE", "1");
  vi.stubEnv("OD_DESKTOP_WORK_PAGES", page);
}

it.each([undefined, "0"])("preserves existing passthrough when disabled (%s)", async (value) => {
  vi.stubEnv("OD_DESKTOP_PRIVILEGE", value);
  vi.stubEnv("OD_DESKTOP_WORK_PAGES", "invalid");
  const original = {
    [name]: "untrusted",
    "cache-control": "private",
    "accept-encoding": "gzip",
    "if-none-match": "old",
  };
  const seen: IncomingMessage["headers"][] = [];
  using site = await relay((req, res) => {
    seen.push(req.headers);
    res
      .writeHead(req.url === path ? 200 : 302, {
        ...html,
        [name]: req.headers[name],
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
    expect(reply.headers).toMatchObject({
      ...html,
      [name]: "untrusted",
      "cache-control": "private",
      "cdn-cache-control": "public",
      etag: "old",
      "last-modified": "yesterday",
      ...(url !== path && { location: path }),
    });
  }
  expect(seen).toMatchObject([original, original]);
});

it("strips both directions outside the media route, even on a redirect", async () => {
  enable();
  const seen: string[][] = [];
  using site = await relay((req, res) => {
    seen.push(req.headersDistinct[name] ?? []);
    res.writeHead(302, { location: path, [name]: ["studio-v1", "duplicate"] }).end();
  });
  const result = await site.read("/login", { ...navigation, [name]: "studio-v1" });
  expect(result.status).toBe(302);
  expect(result.headers.location).toBe(path);
  expect(result.headers[name]).toBeUndefined();
  expect(seen).toEqual([[]]);
});

it("issues one fresh marker only after matching the complete pinned document", async () => {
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
  const req = site.start(path, navigation);
  const received = once(req, "response");
  req.end();
  const [reply] = (await received) as [IncomingMessage];
  reply.resume();
  expect(seen).toMatchObject([
    { "accept-encoding": "identity", "cache-control": "no-cache, no-store" },
  ]);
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

it.each([name, "accept", "sec-fetch-mode", "sec-fetch-dest"])(
  "rejects duplicate %s request fields",
  async (field) => {
    enable();
    const seen: string[][] = [];
    using site = await relay((req, res) => {
      seen.push(req.headersDistinct[name] ?? []);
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

it.each(["", "/studio"])("pins only the homepage and 18 catalog paths under '%s'", (prefix) => {
  const origin = prefix ? studioSite.publicOrigin : productionOrigin;
  const pages = desktopPages(
    {
      OD_PROD_FULL_SITE: "1",
      OD_DEPLOYMENT_ENV: "prod",
      OD_DESKTOP_PRIVILEGE: "1",
      OD_DESKTOP_WORK_PAGES: [origin + prefix + "/", homeDigest, digest].join(","),
    },
    prefix ? origin : undefined,
  );
  const images = ["text-to-image", "image-edit", "remove-background", "image-blend", "relight"];
  const videos = ["text-to-video", "image-to-video", "video-camera-control", "video-multi-shot"];
  const expected = new Map([[prefix + "/", homeDigest]]);
  for (const scene of [...images, ...videos]) expected.set(prefix + "/create/" + scene, digest);
  for (const scene of images) expected.set(prefix + "/design/" + scene, digest);
  for (const scene of videos) expected.set(prefix + "/cinema/" + scene, digest);
  expect(pages).toEqual(expected);
});

it("checks homepage and work page bytes independently and ignores query values", async () => {
  enable();
  let content = home;
  using site = await relay((_, res) => {
    res.writeHead(200, { ...html, "content-length": content.length }).end(content);
  });
  for (const url of [
    "/",
    "/?next=/project",
    path,
    path + "?next=/",
    "/design/relight",
    "/cinema/image-to-video",
  ]) {
    const homepage = url.split("?", 1)[0] === "/";
    content = homepage ? home : body;
    expect((await site.read(url, navigation)).headers[name]).toBe("studio-v1");
    content = homepage ? body : home;
    expect((await site.read(url, navigation)).headers[name]).toBeUndefined();
  }
});

it("withholds privilege outside an exact work page navigation", async () => {
  enable();
  using site = await relay(serve);
  for (const url of [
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

it("rejects redirects, errors, ambiguous HTML, downloads and unpinned bodies", async () => {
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
    { "content-encoding": "gzip" },
    { "content-range": "bytes 0-21/50" },
    { location: "/login" },
    { refresh: "0;url=/login" },
  ])
    await check();
  extra = {};
  content = "x".repeat(body.length);
  await check();
});

it("rejects invalid switches, hosts, paths and pins", () => {
  const env = {
    OD_PROD_FULL_SITE: "1",
    OD_DEPLOYMENT_ENV: "prod",
    OD_DESKTOP_PRIVILEGE: "1",
    OD_DESKTOP_WORK_PAGES: page,
  };
  for (const value of [
    undefined,
    "",
    page + "," + page,
    page + "=",
    page.slice(0, -1),
    page.replace(root, root + "media"),
    page.replace(root, root + "studio/"),
    page.replace(root, root + "?share"),
    page.replace(root, root + "#preview"),
    page.replace(homeDigest, ""),
    page.replace(homeDigest, homeDigest.toUpperCase()),
    page.replace(digest, ""),
    page.replace("," + digest, ""),
    page.replace(productionOrigin, "https://other.test"),
  ])
    expect(() => desktopPages({ ...env, OD_DESKTOP_WORK_PAGES: value })).toThrow(
      "OD_DESKTOP_WORK_PAGES",
    );
  for (const change of [
    { OD_DESKTOP_PRIVILEGE: "true" },
    { OD_PROD_FULL_SITE: "0" },
    { OD_PROD_GAME_MOUNT: "1" },
    { OD_PROD_MOTION_MOUNT: "1" },
    { OD_DEPLOYMENT_ENV: "test" },
  ])
    expect(() => desktopPages({ ...env, ...change })).toThrow("OD_DESKTOP_PRIVILEGE");
});

it.each([
  { kind: "chunked", content: body },
  { kind: "empty", content: "" },
  { kind: "oversized", content: "x".repeat(1024 * 1024 + 1) },
])("passes through a pinned $kind response without a marker", async ({ kind, content }) => {
  enable();
  vi.stubEnv(
    "OD_DESKTOP_WORK_PAGES",
    [root, homeDigest, createHash("sha256").update(content).digest("hex")].join(","),
  );
  using site = await relay((_, res) => {
    res.setHeader("content-type", "text/html");
    if (kind === "chunked") res.write(content);
    else res.setHeader("content-length", content.length);
    res.end(kind === "chunked" ? undefined : content);
  });
  const reply = await site.read(path, navigation);
  expect(reply.headers[name]).toBeUndefined();
  expect(reply.body).toBe(content);
});

it("strips both sides of a WebSocket upgrade", async () => {
  enable();
  using site = await relay(undefined);
  const seen: string[][] = [];
  site.upstreamServer.on("upgrade", (incoming, socket) => {
    seen.push(incoming.headersDistinct[name] ?? []);
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Connection: Upgrade",
        "Upgrade: websocket",
        "X-OD-Desktop-Privilege: studio-v1",
        name + ": duplicate",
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
  });
  const received = once(request, "upgrade");
  request.end();
  const [reply, socket] = await received;
  socket.destroy();
  expect(seen).toEqual([[]]);
  expect(reply.headersDistinct[name]).toBeUndefined();
});
