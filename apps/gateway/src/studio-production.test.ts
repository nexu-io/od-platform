import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  productionFixture,
  studioEnvironment,
  studioSite,
  studioProof,
} from "../../../scripts/lib/production-site-fixture.ts";
import { readProductionSite } from "./env.ts";
import { siteMount } from "./production-route.ts";

vi.hoisted(() => vi.stubEnv("OD_STUDIO_GATEWAY", "1"));

const key = randomBytes(32);

beforeEach(() => {
  for (const [name, value] of Object.entries(studioEnvironment(key))) vi.stubEnv(name, value);
});
afterEach(() => vi.unstubAllEnvs());

it("binds the dedicated gateway to the production Game service without mounts", () => {
  const site = readProductionSite()!;
  expect(siteMount(site).gameService).toBe("http://opengame-api.opengame.svc.cluster.local");
  expect(site).toMatchObject({ forward: true, motion: false, game: false });
  expect(site.studio?.publicOrigin).toBe(studioSite.publicOrigin);
  expect(site.studio?.origin).toBe(studioSite.origin);
});

it.each([
  ["OD_STUDIO_SAME_SITE_ENABLED", undefined],
  ["OD_STUDIO_SAME_SITE_ENABLED", "0"],
  ["OD_STUDIO_SAME_SITE_ENABLED", "true"],
  ["OD_STUDIO_SAME_SITE_SIGNING_KEY", undefined],
  ["OD_STUDIO_SAME_SITE_SIGNING_KEY", "invalid"],
  ["OD_STUDIO_ROUTER_SIGNING_KEY", "present"],
  ["OD_STUDIO_SITE", "0"],
  ["OD_DEPLOYMENT_ENV", "test"],
  ["OD_PROD_FULL_SITE", "0"],
  ["OD_ACCOUNT_ROLLOUT", "1"],
  ["OD_PROD_GAME_MOUNT", "1"],
  ["OD_PROD_MOTION_MOUNT", "1"],
  ["OD_PROD_PROXY_CHAIN", "127.0.0.1/32;192.0.2.0/24"],
  ["OD_PROD_APP_DELIVERY", "1"],
  ["OD_POINTER_DDB_TABLE", "test"],
  ["OD_TEST_SITE_HOST", "test.invalid"],
  ["OD_PR_PREVIEW_CONFIG", "/preview"],
] as const)("refuses a missing or mixed setting %s=%s", (name, value) => {
  vi.stubEnv(name, value);
  expect(readProductionSite).toThrow(
    /OD_STUDIO_|production Studio|OD_ACCOUNT_ROLLOUT|Production routing/u,
  );
});

it.each([
  { publicOrigin: "https://open-design.powerformer.net" },
  { origin: "https://studio-origin.example" },
  { proxyChain: "127.0.0.1/32" },
  { proxyChain: studioSite.proxyChain + ";192.0.2.0/24" },
])("rejects an unexpected Studio origin or trusted hop count %j", (change) => {
  const site = { ...studioSite, ...change };
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify(site));
  vi.stubEnv("OD_PROD_PROXY_CHAIN", site.proxyChain);
  expect(readProductionSite).toThrow(/OD_STUDIO_SITE|production Studio/u);
});

it("rejects direct connections even with valid Router proof and forged proxy headers", async () => {
  const proxyChain = "192.0.2.0/24;172.64.0.0/13";
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...studioSite, proxyChain }));
  using site = await productionFixture(
    { forward: true, motion: false, game: false },
    undefined,
    undefined,
    proxyChain,
  );
  const reached = vi.fn<() => void>();
  site.upstreamServer.on("request", reached);
  const target = "/studio/auth/logout";
  const headers = {
    host: new URL(studioSite.origin).host,
    ...studioProof(key, target, "POST", "203.0.113.32"),
  };
  expect((await site.read(target, headers, "POST")).status).toBe(403);
  expect(reached).not.toHaveBeenCalled();
});

const flags = { forward: true, motion: false, game: false };
const visitor = "203.0.113.32";
function signed(target: string, age = 0) {
  return {
    host: new URL(studioSite.origin).host,
    ...studioProof(key, target, "GET", visitor, age),
  };
}

it("samples Studio rejections by failure class and emits only safe fields", async () => {
  using warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  using site = await productionFixture(flags, undefined, undefined, studioSite.proxyChain);
  const target = "/studio/?private=query";
  const proof = signed(target);
  const unsigned: Record<string, string> = { ...proof, cookie: "private=value" };
  delete unsigned["x-od-studio-signature"];
  using clock = vi.spyOn(performance, "now").mockReturnValue(1);
  async function check(headers: Record<string, string>, reason: string, hop: string, kind: string) {
    warnings.mockClear();
    const reply = await site.read(target, headers);
    expect([reply.status, reply.body, reply.headers["cache-control"]]).toEqual([
      403,
      "",
      "no-store",
    ]);
    expect(warnings.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      {
        event: "site_request_rejected",
        status: 403,
        request_id: reply.headers["x-od-request-id"],
        reason,
        hop,
        hop_class: kind,
      },
    ]);
  }
  await check(unsigned, "missing_signature", "client", "ipv4");
  expect((await site.read(target, unsigned)).status).toBe(403);
  expect(warnings).toHaveBeenCalledTimes(1);
  await check({ ...proof, "x-od-studio-signature": "invalid" }, "invalid_proof", "client", "ipv4");
  await check({ ...proof, "x-forwarded-for": "bad" }, "proxy_chain", "proxy", "malformed");
  await check(
    { ...proof, ...studioProof(key, target, "GET", "::") },
    "invalid_client",
    "client",
    "unspecified",
  );
  clock.mockReturnValue(60_001);
  warnings.mockClear();
  const next = await site.read(target, unsigned);
  expect(warnings).toHaveBeenCalledTimes(5);
  expect(JSON.parse(String(warnings.mock.calls[0]?.[0]))).toMatchObject({
    event: "site_rejection_summary",
    reason: "missing_signature",
    total: 2,
    suppressed: 1,
  });
  expect(JSON.parse(String(warnings.mock.calls[4]?.[0]))).toMatchObject({
    event: "site_request_rejected",
    request_id: next.headers["x-od-request-id"],
  });
});

it("keeps a future-dated nonce until the last valid second", async () => {
  using site = await productionFixture(flags, undefined, undefined, studioSite.proxyChain);
  const target = "/studio/";
  const now = Date.now();
  using clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const proof = signed(target, -60);
  expect((await site.read(target, signed(target, -61))).status).toBe(403);
  expect((await site.read(target, proof)).status).toBe(200);
  clock.mockReturnValue(now + 120_000);
  expect((await site.read(target, signed(target, 60))).status).toBe(200);
  expect((await site.read(target, proof)).status).toBe(403);
});

it("trusts only the signed visitor after verifying the socket and rightmost edge", async () => {
  using warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const seen: unknown[] = [];
  using site = await productionFixture(
    flags,
    undefined,
    (req, res) => {
      seen.push([
        req.headers["x-forwarded-for"],
        req.headers["x-real-ip"],
        req.headers["cf-connecting-ip"],
      ]);
      res.end();
    },
    studioSite.proxyChain,
  );
  const target = "/studio/";
  const other = "192.0.2.18";
  const edge = "172.64.32.10";
  for (const [chain, report] of [
    [other + ", " + edge, other],
    [visitor + ", " + edge, undefined],
    [edge, visitor],
    [other + ", " + visitor + ", " + edge, visitor],
    ["malformed, " + edge, "malformed"],
    ["::, " + edge, "::"],
  ] as const) {
    const proof: Record<string, string> = { ...signed(target), "x-forwarded-for": chain };
    if (report === undefined) delete proof["cf-connecting-ip"];
    else proof["cf-connecting-ip"] = report;
    const before = seen.length;
    for (const invalid of [
      { ...proof, "x-od-studio-signature": "invalid" },
      { ...proof, "x-od-studio-client-ip": other },
    ])
      expect((await site.read(target, invalid)).status).toBe(403);
    expect(seen).toHaveLength(before);
    warnings.mockClear();
    expect((await site.read(target, proof)).status).toBe(200);
    expect(seen).toHaveLength(before + 1);
    expect(seen.at(-1)).toEqual([visitor, visitor, undefined]);
    const xffMatches = chain.split(", ").at(-2) === visitor;
    const cfMatches = report === visitor;
    expect(warnings.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
      xffMatches && cfMatches
        ? []
        : [
            {
              event: "studio_client_ip_mismatch",
              xff_matches: xffMatches,
              cf_matches: cfMatches,
            },
          ],
    );
  }
});

it.each([
  ["/studio/motion", 200, 2],
  ["/studio/auth", 502, 1],
  ["/studio/auth/callback?code=fixture", 502, 1],
  ["/studio/%61uth/callback", 502, 1],
  ["/studio/au%74h%2Fcallback", 502, 1],
  ["/studio/cloud-api/projects", 502, 1],
] as const)("limits reused-socket navigation attempts on %s", async (target, status, count) => {
  const sockets: unknown[] = [];
  using site = await productionFixture(
    flags,
    undefined,
    (req, res) => {
      sockets.push(req.socket);
      if (sockets.length === 2) req.socket.destroy();
      else res.end("ok");
    },
    studioSite.proxyChain,
  );
  const read = (url: string) =>
    site.read(url, {
      ...signed(url),
      "sec-fetch-dest": "document",
      "sec-fetch-mode": "navigate",
    });
  expect((await read("/studio/")).status).toBe(200);
  const reply = await read(target);
  expect(sockets[1]).toBe(sockets[0]);
  expect(reply.status).toBe(status);
  expect(sockets).toHaveLength(count + 1);
});

it("preserves error bytes and status while disabling caching", async () => {
  const target = "/studio/auth/session";
  const body = Buffer.from([0, 254, 13, 10, 255]);
  using site = await productionFixture(
    flags,
    undefined,
    (_, res) => {
      res.writeHead(409, { "Cache-Control": "public" }).end(body);
    },
    studioSite.proxyChain,
  );
  const reply = await site.read(target, signed(target));
  expect(reply.status).toBe(409);
  expect(reply.data).toEqual(body);
  expect(reply.headers["cache-control"]).toBe("no-store");
});

it("keeps no-store and no-transform on Studio event streams", async () => {
  const target = "/studio/cloud-api/events";
  using site = await productionFixture(
    flags,
    undefined,
    (_, res) => {
      res
        .writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "public, max-age=60",
        })
        .end("data: 1\n\n");
    },
    studioSite.proxyChain,
  );
  const reply = await site.read(target, { ...signed(target), accept: "text/event-stream" });
  expect(reply.status).toBe(200);
  expect(reply.headers["cache-control"]).toBe("no-store, no-transform");
  expect(reply.headers["x-accel-buffering"]).toBe("no");
});

it("forwards a signed OAuth POST from a Cloudflare IPv6 client", async () => {
  const target = "/studio/oauth";
  const client = "2a06:98c0:3600::103";
  using site = await productionFixture(
    flags,
    undefined,
    (req, res) => res.end(req.headers["x-forwarded-for"]),
    studioSite.proxyChain,
  );
  const reached = vi.fn<() => void>();
  site.upstreamServer.on("request", reached);
  const reply = await site.read(
    target,
    {
      host: new URL(studioSite.origin).host,
      ...studioProof(key, target, "POST", "2A06:98C0:3600:0::103"),
    },
    "POST",
  );
  expect([reply.status, reached.mock.calls.length, reply.body]).toEqual([200, 1, client]);
});

it("rejects absent, expired, replayed and mismatched proofs before reaching Game", async () => {
  const target = "/studio/oauth";
  const client = "2a06:98c0:3600::103";
  const proof = (age = 0) => ({
    host: new URL(studioSite.origin).host,
    ...studioProof(key, target, "POST", client, age),
  });
  using site = await productionFixture(flags, undefined, undefined, studioSite.proxyChain);
  const reached = vi.fn<() => void>();
  site.upstreamServer.on("request", reached);
  const prior = proof();
  expect((await site.read(target, prior, "POST")).status).toBe(200);
  expect(reached).toHaveBeenCalledOnce();
  reached.mockClear();
  const missing = new Map(Object.entries(proof()));
  missing.delete("x-od-studio-signature");
  for (const headers of [
    Object.fromEntries(missing),
    prior,
    proof(61),
    { ...proof(), "x-od-studio-client-ip": visitor },
    { ...proof(), "x-forwarded-for": client + ", 192.0.2.1" },
    { ...proof(), "x-forwarded-for": "" },
    ...["::", "0.0.0.0", "::ffff:0.0.0.0", "bad"].map((ip) => ({
      host: new URL(studioSite.origin).host,
      ...studioProof(key, target, "POST", ip),
    })),
  ])
    expect((await site.read(target, headers, "POST")).status).toBe(403);
  expect(reached).not.toHaveBeenCalled();
});

const asset = "/studio/editor-assets/App-CO-Hr2Wy.js";
const immutable = "public, max-age=31536000, immutable";
const cdn = {
  "CDN-Cache-Control": "public, max-age=3600",
  "Cloudflare-CDN-Cache-Control": "public, max-age=3600",
  "Surrogate-Control": "max-age=3600",
};

async function readStudioCache(
  site: Awaited<ReturnType<typeof productionFixture>>,
  target: string,
  method = "GET",
  extraHeaders: Record<string, string> = {},
) {
  return site.read(
    target,
    {
      host: new URL(studioSite.origin).host,
      ...studioProof(key, target, method, visitor),
      ...extraHeaders,
    },
    method,
  );
}

async function readStudioCacheSnapshot(
  site: Awaited<ReturnType<typeof productionFixture>>,
  target: string,
  method = "GET",
  extraHeaders: Record<string, string> = {},
) {
  const reply = await readStudioCache(site, target, method, extraHeaders);
  return {
    status: reply.status,
    cacheControl: reply.headers["cache-control"],
    cdn: reply.headers["cdn-cache-control"],
    cfCdn: reply.headers["cloudflare-cdn-cache-control"],
  };
}

it.each([
  ["GET", asset, 200, "text/javascript; charset=utf-8"],
  ["HEAD", asset + "?v=1", 200, "application/javascript"],
  ["GET", "/studio/editor-assets/App-CCca-hyU.css", 304, undefined],
  ["HEAD", asset, 304, "text/javascript"],
  ["GET", "/studio/editor-assets/Font-DFgc51Nt.woff2", 206, "font/woff2"],
  ["GET", "/studio/editor-assets/image-a1b2_c3d.webp", 200, "image/webp"],
  [
    "GET",
    "/studio/opentv-app/assets/index-CIQEBjT_.js",
    200,
    "application/javascript; charset=utf-8",
  ],
  ["HEAD", "/studio/opentv-app/assets/vendor-ui-NYgxGzlB.css", 200, "text/css; charset=utf-8"],
  ["GET", "/studio/opentv-app/assets/DMSerifText-Regular-RZDsWePl.ttf", 200, "font/ttf"],
  ["GET", "/studio/opentv-app/assets/opentv-api-B1-n65XX.js", 304, undefined],
] as const)(
  "retains browser caching for %s %s (%i) and allows one day at the edge",
  async (method, target, code, type) => {
    using site = await productionFixture(
      flags,
      undefined,
      (_, res) => {
        res
          .writeHead(code, {
            ...cdn,
            "cache-control": immutable,
            ...(type && { "content-type": type }),
            etag: '"fixture"',
          })
          .end();
      },
      studioSite.proxyChain,
    );
    const reply = await readStudioCache(site, target, method);
    expect(reply.status).toBe(code);
    expect(reply.headers).toMatchObject({
      "cache-control": immutable,
      "cdn-cache-control": "public, max-age=86400",
      etag: '"fixture"',
    });
    expect(reply.headers["cloudflare-cdn-cache-control"]).toBeUndefined();
    expect(reply.headers["surrogate-control"]).toBeUndefined();
  },
);

it("keeps untrusted paths, private responses and non-assets out of the browser cache", async () => {
  let code = 200;
  let extra: Record<string, string> = {};
  using site = await productionFixture(
    flags,
    undefined,
    (_, res) => {
      res
        .writeHead(code, {
          ...cdn,
          "cache-control": immutable,
          "content-type": "text/javascript",
          ...extra,
        })
        .end();
    },
    studioSite.proxyChain,
  );
  const check = async (target: string, expected: number, method = "GET") => {
    expect(await readStudioCacheSnapshot(site, target, method)).toEqual({
      status: expected,
      cacheControl: "no-store",
      cdn: undefined,
      cfCdn: undefined,
    });
  };
  for (const target of [
    "/studio/",
    "/studio/auth/session",
    "/studio/cloud-api/projects",
    "/studio/guide-assets/viewer.js",
    "/studio/editor-assets/main.js",
    "/studio/editor-assets/epm-game-abcdefgh.webp",
    "/studio/editor-assets/index-short.js",
    "/studio/editor-assets/a-b1234567.js.map",
    "/studio/editor-assets/%41pp-CO-Hr2Wy.js",
    "/studio/editor-assets%2FApp-CO-Hr2Wy.js",
    "/studio/editor-assets/nested/App-CO-Hr2Wy.js",
    "/studio/editor-assets/app..test-CO-Hr2Wy.js",
    "/studio/other/editor-assets/App-CO-Hr2Wy.js",
    "/studio/opentv-app/",
    "/studio/opentv-app/main.js",
    "/studio/opentv-app/assets/main.js",
    "/studio/opentv-app/covers/demo-12345678.jpg",
    "/studio/opentv-app/assets/a-b1234567.js.map",
    "/studio/opentv-app/assets/nested/index-CIQEBjT_.js",
    "/studio/opentv-app/assets/app..test-CIQEBjT_.js",
  ])
    await check(target, 200);
  extra = { "content-type": "application/octet-stream" };
  await check("/studio/opentv-app/assets/DMSerifText-Regular-RZDsWePl.ttf", 200);
  extra = {};
  for (const traversal of ["..", "%2e%2e"])
    await check("/studio/editor-assets/" + traversal + "/App-CO-Hr2Wy.js", 400);
  await check(asset, 200, "POST");
  for (code of [302, 404, 500]) await check(asset, code);
  code = 200;
  for (extra of [
    { "set-cookie": "preference=dark" },
    { "cache-control": "public, max-age=3600" },
    { "cache-control": "immutable" },
    { "cache-control": immutable + ", PRIVATE" },
    { "cache-control": immutable + ', private="cookie"' },
    { "cache-control": immutable + ", No-Store" },
    { "content-type": "Text/HTML; charset=utf-8" },
    { "content-type": "application/json" },
  ])
    await check(asset, code);
  code = 304;
  extra = { "content-type": "text/html" };
  await check(asset, code);
});

it.each([
  [
    "GET",
    "/studio/motion-api/assets/11111111-1111-4111-8111-111111111111/versions/22222222-2222-4222-8222-222222222222/thumbnail?spec=w320",
    200,
    "image/webp",
    "image",
  ],
  [
    "GET",
    "/studio/motion-api/assets/11111111-1111-4111-8111-111111111111/versions/22222222-2222-4222-8222-222222222222/file",
    206,
    "video/mp4",
    "video",
  ],
  [
    "HEAD",
    "/studio/cloud-api/assets/11111111-1111-4111-8111-111111111111/versions/22222222-2222-4222-8222-222222222222/file",
    200,
    "audio/mpeg",
    "audio",
  ],
  [
    "GET",
    "/studio/motion-api/apps/drama-ad/runs/run_abc123/artifacts/final?v=1",
    304,
    undefined,
    "video",
  ],
] as const)(
  "preserves private, no-cache for embedded private media %s %s (%i, dest=%s) without CDN caching",
  async (method, target, code, type, dest) => {
    using site = await productionFixture(
      flags,
      undefined,
      (_, res) => {
        res
          .writeHead(code, {
            ...cdn,
            "cache-control": "private, no-cache",
            ...(type && { "content-type": type }),
            etag: '"media-v1"',
            vary: "Cookie, Authorization",
          })
          .end();
      },
      studioSite.proxyChain,
    );
    const reply = await readStudioCache(site, target, method, { "sec-fetch-dest": dest });
    expect(reply.status).toBe(code);
    expect(reply.headers).toMatchObject({
      "cache-control": "private, no-cache",
      "cdn-cache-control": "no-store",
      etag: '"media-v1"',
      vary: "Cookie, Authorization, Sec-Fetch-Dest",
    });
    expect(reply.headers["cloudflare-cdn-cache-control"]).toBeUndefined();
    expect(reply.headers["surrogate-control"]).toBeUndefined();
  },
);

it("forces no-store on private media routes when Sec-Fetch-Dest, ETag, policy, method, or MIME type is unsafe", async () => {
  const mediaTarget =
    "/studio/motion-api/assets/11111111-1111-4111-8111-111111111111/versions/22222222-2222-4222-8222-222222222222/file";
  const malformedUuid = "a".repeat(36);
  let code = 200;
  let upstream: Record<string, string | undefined> = {};
  using site = await productionFixture(
    flags,
    undefined,
    (_, res) => {
      const headers: Record<string, string> = {
        ...cdn,
        "cache-control": "private, no-cache",
        "content-type": "video/mp4",
        etag: '"media-v1"',
      };
      for (const [k, v] of Object.entries(upstream)) {
        if (v === undefined) delete headers[k];
        else headers[k] = v;
      }
      res.writeHead(code, headers).end();
    },
    studioSite.proxyChain,
  );
  const check = async (
    target: string,
    expected: number,
    method = "GET",
    extraHeaders: Record<string, string> = { "sec-fetch-dest": "video" },
  ) => {
    expect(await readStudioCacheSnapshot(site, target, method, extraHeaders)).toEqual({
      status: expected,
      cacheControl: "no-store",
      cdn: undefined,
      cfCdn: undefined,
    });
  };
  for (const extraHeaders of [
    {},
    { "sec-fetch-dest": "document" },
    { "sec-fetch-dest": "iframe" },
    { "sec-fetch-dest": "empty" },
    { "sec-fetch-dest": "image, document" },
  ]) {
    await check(mediaTarget, 200, "GET", extraHeaders);
  }
  for (const target of [
    "/studio/auth/session",
    "/studio/motion-api/apps/drama-ad/runs/run_abc123/export.zip",
    "/studio/motion-api/assets/not-a-uuid/versions/22222222-2222-4222-8222-222222222222/file",
    `/studio/motion-api/assets/${malformedUuid}/versions/22222222-2222-4222-8222-222222222222/file`,
    `/studio/motion-api/assets/11111111-1111-4111-8111-111111111111/versions/${malformedUuid}/thumbnail`,
    `/studio/cloud-api/assets/${malformedUuid}/versions/22222222-2222-4222-8222-222222222222/file`,
    `/studio/cloud-api/assets/11111111-1111-4111-8111-111111111111/versions/${malformedUuid}/file`,
    "/studio/motion-api/apps/drama-ad/runs/run_abc123/artifacts/a..b",
  ]) {
    await check(target, 200);
  }
  await check(mediaTarget, 200, "POST");
  for (code of [302, 404, 500]) await check(mediaTarget, code);
  code = 200;
  for (upstream of [
    { etag: undefined },
    { "set-cookie": "sid=1" },
    { "cache-control": "private, no-store" },
    { "cache-control": "private, max-age=3600" },
    { "cache-control": "public, no-cache" },
    { "cache-control": 'private, no-cache="Authorization"' },
    { "content-type": "text/html; charset=utf-8" },
    { "content-type": "application/json" },
  ]) {
    await check(mediaTarget, 200);
  }
  upstream = { "clear-site-data": '"cache"', "content-type": "application/json" };
  const logout = await readStudioCache(site, "/studio/auth/logout", "POST");
  expect(logout.status).toBe(200);
  expect(logout.headers["cache-control"]).toBe("no-store");
  expect(logout.headers["clear-site-data"]).toBe('"cache"');
});

it("prevents an upgraded Studio connection from inheriting asset cache directives", async () => {
  using site = await productionFixture(flags, undefined, undefined, studioSite.proxyChain);
  site.upstreamServer.once("upgrade", (_, socket) => {
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
        "Cache-Control: public, immutable\r\nCDN-Cache-Control: public\r\n\r\n",
    );
  });
  const req = site.start(asset, { ...signed(asset), connection: "Upgrade", upgrade: "websocket" });
  const upgraded = once(req, "upgrade");
  req.end();
  const [reply, socket] = await upgraded;
  socket.destroy();
  expect(reply.statusCode).toBe(101);
  expect(reply.headers["cache-control"]).toBe("no-store");
  expect(reply.headers["cdn-cache-control"]).toBeUndefined();
});

it("preserves Studio rejection responses if warnings fail", async () => {
  using site = await productionFixture(flags, undefined, undefined, studioSite.proxyChain);
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {
    throw new Error("warning unavailable");
  });
  const target = "/studio/";
  const proof = signed(target);
  for (const headers of [
    { ...proof, "x-forwarded-for": "bad" },
    { ...proof, "x-od-studio-signature": "invalid" },
    { ...proof, ...studioProof(key, target, "GET", "::") },
  ]) {
    const reply = await site.read(target, headers);
    expect([reply.status, reply.body, reply.headers["cache-control"]]).toEqual([
      403,
      "",
      "no-store",
    ]);
    expect(reply.headers["x-od-request-id"]).toEqual(expect.any(String));
  }
  expect(warn).toHaveBeenCalledTimes(3);
});

it("requires Router verification and a Game declaration for desktop navigation", async () => {
  const path = "/studio/create/image-edit";
  const home = "<html>home</html>";
  const body = "<html>studio</html>";
  const name = "x-od-desktop-privilege";
  vi.stubEnv("OD_DESKTOP_PRIVILEGE", "1");
  using site = await productionFixture(
    flags,
    undefined,
    (req, res) => {
      const content = req.url?.split("?", 1)[0] === "/studio/" ? home : body;
      res
        .writeHead(200, {
          "content-type": "text/html",
          "content-length": String(content.length),
          "x-od-studio-shell": "v1",
          ...(req.headers[name] && { [name]: req.headers[name] }),
        })
        .end(content);
    },
    studioSite.proxyChain,
  );
  const nav = {
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    "user-agent": "OpenDesignNextTest/1.0.0 Electron/46.0.0",
  };
  const unsigned = await site.read(path, nav);
  expect(unsigned.status).toBe(403);
  expect(unsigned.headers[name]).toBeUndefined();
  const spoof = await site.read(path, { ...signed(path), ...nav, [name]: "studio-v1" });
  expect(spoof.headers[name]).toBeUndefined();
  const result = await site.read(path, { ...signed(path), ...nav });
  expect(result.headers[name]).toBe("studio-v1");
  expect(result.body).toBe(body);
  for (const target of [
    "/studio/",
    "/studio/?utm_source=desktop",
    path + "?tab=library",
    "/studio/design/relight",
    "/studio/cinema/video-multi-shot",
  ]) {
    const proof = { ...signed(target), ...nav };
    const reply = await site.read(target, proof);
    expect(reply.headers["x-od-studio-shell"]).toBeUndefined();
    expect(reply.headers[name]).toBe("studio-v1");
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect((await site.read(target, proof)).status).toBe(403);
  }
  for (const target of [
    "/studio",
    "/studio/?entry=1",
    path + "?next=/editor",
    "/studio/?project=a",
    "/studio/media",
    "/studio/editor/p1",
    "/studio/assets",
    "/studio/project",
    "/studio/sound",
    path + "/",
    "/studio/auth/session",
  ]) {
    expect((await site.read(target, { ...signed(target), ...nav })).headers[name]).toBeUndefined();
  }
});
