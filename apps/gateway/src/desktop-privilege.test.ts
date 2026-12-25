import { createHash } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { productionFixture } from "../../../scripts/lib/production-site-fixture.ts";
import { productionOrigin } from "../../../registry/production-site.ts";
import { desktopPages } from "./desktop-privilege.ts";

const path = "/editor/abc-123";
const body = "<html>workspace</html>";
const digest = createHash("sha256").update(body).digest("hex");
const page = productionOrigin + path + "=" + digest;
const name = "x-od-desktop-privilege";
const flags = { forward: true, motion: false, game: false };
const navigation = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
const html = { "content-type": "text/html; charset=utf-8", "content-length": String(body.length) };
const forged = { [name]: ["first", "second, studio-v1"] };

afterEach(() => vi.unstubAllEnvs());

function enable() {
  vi.stubEnv("OD_DESKTOP_PRIVILEGE", "1");
  vi.stubEnv("OD_DESKTOP_WORK_PAGES", page);
}

it.each([undefined, "0"])("preserves existing passthrough when disabled (%s)", async (value) => {
  vi.stubEnv("OD_DESKTOP_PRIVILEGE", value);
  vi.stubEnv("OD_DESKTOP_WORK_PAGES", "invalid");
  using site = await productionFixture(flags, undefined, (req, res) => {
    res
      .writeHead(200, {
        ...html,
        [name]: req.headers[name],
        "cache-control": "private",
        etag: "old",
      })
      .end(body);
  });
  const reply = await site.read(path, { ...navigation, [name]: "original" });
  expect(reply.data).toEqual(Buffer.from(body));
  expect(reply.headers).toMatchObject({
    [name]: "original",
    "cache-control": "private",
    etag: "old",
  });
});

it("removes duplicate request and response fields and prevents cache reuse", async () => {
  enable();
  const seen: string[][] = [];
  using site = await productionFixture(flags, undefined, (req, res) => {
    seen.push(req.headersDistinct[name] ?? []);
    res
      .writeHead(200, {
        ...html,
        ...forged,
        "X-OD-Desktop-Privilege": "third",
        "cache-control": "public",
        "cdn-cache-control": "public",
        "cloudflare-cdn-cache-control": "public",
        "surrogate-control": "max-age=60",
        etag: "old",
        "last-modified": "old",
      })
      .end(body);
  });
  const req = site.start(path, navigation);
  req.setHeader("X-OD-Desktop-Privilege", ["one", "two, three"]);
  const received = once(req, "response");
  req.end();
  const [reply] = (await received) as [IncomingMessage];
  reply.resume();
  expect(seen).toEqual([[]]);
  expect(reply.headersDistinct[name]).toEqual(["studio-v1"]);
  expect(reply.headers["cache-control"]).toBe("no-store");
  for (const key of [
    "cdn-cache-control",
    "cloudflare-cdn-cache-control",
    "surrogate-control",
    "etag",
    "last-modified",
  ])
    expect(reply.headers[key]).toBeUndefined();
  expect((await site.read(path)).headers[name]).toBeUndefined();
});

it("withholds privilege outside an exact editor navigation", async () => {
  enable();
  using site = await productionFixture(flags, undefined, (_, res) =>
    res.writeHead(200, { ...html, ...forged }).end(body),
  );
  for (const url of [
    "/",
    "/login",
    "/auth/callback",
    "/oauth/authorize",
    "/share/a",
    "/preview/a",
    "/play/a",
    "/editor/other",
    path + "/",
    path + "?preview",
    path + "?share=1",
    path + "?",
    path + "#preview",
    "/editor/%61bc-123",
  ]) {
    expect((await site.read(url, navigation)).headers[name]).toBeUndefined();
  }
  for (const [key, value] of [
    ["sec-fetch-dest", "iframe"],
    ["sec-fetch-dest", "script"],
    ["sec-fetch-mode", "cors"],
    ["accept", "application/json"],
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
  using site = await productionFixture(flags, undefined, (_, res) =>
    res.writeHead(status, { ...html, ...forged, ...extra }).end(content),
  );
  const check = async () =>
    expect((await site.read(path, navigation)).headers[name]).toBeUndefined();
  for (status of [206, 301, 302, 307, 308, 401, 404, 500]) await check();
  status = 200;
  for (extra of [
    { "content-type": "application/json" },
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
    page.replace(path, "/login"),
    page.replace(path, path + "?share"),
    page.replace(path, path + "#preview"),
    page.replace(productionOrigin, "https://other.test"),
  ])
    expect(() => desktopPages({ ...env, OD_DESKTOP_WORK_PAGES: value })).toThrow(
      "OD_DESKTOP_WORK_PAGES",
    );
  for (const change of [
    { OD_DESKTOP_PRIVILEGE: "true" },
    { OD_PROD_FULL_SITE: "0" },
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
    productionOrigin + path + "=" + createHash("sha256").update(content).digest("hex"),
  );
  using site = await productionFixture(flags, undefined, (_, res) => {
    res.setHeader("content-type", "text/html");
    res.setHeader(name, "studio-v1");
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
  using site = await productionFixture(flags);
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
