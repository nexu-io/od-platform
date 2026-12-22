import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  direct,
  productionFixture,
  siteUpstream,
} from "../../../scripts/lib/production-site-fixture.ts";
import { config, studioPreview } from "../../../scripts/lib/test-site-fixture.ts";
import { readProductionSite } from "./env.ts";
import { productionRequestListener } from "./production-site.ts";

const chain = direct + ";10.10.0.0/24;172.64.0.0/13,2a06:98c0::/29";
const worker = "2a06:98c0:3600::103";
const host = new URL(config.origin).host;
const publicHost = new URL(studioPreview).host;
const flags = { forward: true, motion: false, game: false };
const options = { deployment: "test" as const, registry: { products: [] } };
const cookie = "om_session=one; omm_session=two; __Secure-od-motion-test=three";
const signingKey = randomBytes(32);
const clientHeader = "x-od-studio-client-ip";
const clientIp = "203.0.113.32";
const signatureHeader = "x-od-studio-signature";
function signature(
  path: string,
  method: string,
  key = signingKey,
  seconds = 0,
  client = clientIp,
  origin = studioPreview,
) {
  const timestamp = String(Math.floor(Date.now() / 1000) + seconds);
  const nonce = randomBytes(16).toString("hex");
  const input = ["v2", timestamp, nonce, method, origin, config.origin, path, client].join("\n");
  return ["v2", timestamp, nonce, createHmac("sha256", key).update(input).digest("hex")].join(".");
}
function router(path: string, method = "GET", client = clientIp) {
  return {
    host,
    [signatureHeader]: signature(path, method, signingKey, 0, client),
    [clientHeader]: client,
    cookie,
    "x-forwarded-host": publicHost,
    "x-forwarded-proto": "https",
    "x-forwarded-for": worker + ", 172.64.32.10, 10.10.0.2",
    "cf-connecting-ip": worker,
    "x-od-studio-hop": "1",
    "x-original-uri": path,
  };
}

beforeEach(() => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
  vi.stubEnv("OD_STUDIO_ROUTER_SIGNING_KEY", signingKey.toString("hex"));
  vi.stubEnv("OD_TEST_SITE_HOST", host);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...config, proxyChain: chain }));
  vi.stubEnv("OD_PROD_FULL_SITE", "1");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", "0");
  vi.stubEnv("OD_PROD_GAME_MOUNT", "0");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", chain);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("keeps sm 100 separate from mounted delivery and other sites", () => {
  const site = readProductionSite()!;
  expect(site.studioPassthrough).toBeTypeOf("function");
  expect(() =>
    productionRequestListener(
      { ...options, registry: { products: [], gameTestPartition: "stale" } },
      site,
      false,
    ),
  ).toThrow("Invalid Test site");
  for (const key of [
    "OD_POINTER_DDB_ENABLED",
    "OD_APP_ARCHIVE_PREFIX",
    "OD_PROD_GAME_MOUNT",
    "OD_ACCOUNT_ROLLOUT",
    "OD_PROD_MOTION_MOUNT",
  ]) {
    vi.stubEnv(key, "1");
    expect(readProductionSite).toThrow("Invalid Test site");
    vi.stubEnv(key, key.includes("MOUNT") ? "0" : undefined);
  }
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(readProductionSite).toThrow("Invalid Test site");
});

it("delivers the OpenGame response unchanged on the original Studio target", async () => {
  const cookies = [
    "om_session=a; Path=/studio; HttpOnly; Secure",
    "omm_session=b; Path=/studio/auth/legacy-handoff; Domain=" + publicHost,
  ];
  using upstream = await siteUpstream((req, res) => {
    const redirect = req.url?.startsWith("/studio/auth/");
    res
      .writeHead(redirect ? 302 : 200, {
        ...(redirect && { Location: "/studio/?ok=1" }),
        "Set-Cookie": cookies,
        "Cache-Control": redirect ? "private, no-store" : "public, max-age=60",
        Vary: "Accept-Encoding",
        ETag: '"original"',
      })
      .end(req.url);
  });
  using gateway = await productionFixture(flags, options, upstream, chain);
  for (const path of [
    "/studio",
    "/studio/",
    "/studio/studios/game",
    "/studio/motion",
    "/studio/editor/123",
    "/studio/api/motion/runtime-config",
    "/studio/cloud-api/projects?q=a%20b&q=%2B",
    "/studio/motion-api/games",
    "/studio/design-api/list",
    "/studio/auth/login",
    "/studio/auth/legacy-handoff/start",
    "/studio/editor-assets/chunks/en.js",
    "/studio/design-system/app.css",
    "/studio/guide-assets/demo.webp",
  ]) {
    const original = await upstream.directRead(host, path);
    const actual = await gateway.read(path, router(path));
    expect(actual.status).toBe(original.status);
    expect(actual.data).toEqual(original.data);
    for (const key of ["location", "set-cookie", "cache-control", "etag", "vary", "content-length"])
      expect(actual.headers[key]).toEqual(original.headers[key]);
    expect(Object.keys(actual.headers).filter((key) => key.startsWith("x-od-"))).toEqual([]);
  }
});

it.each([clientIp, "2001:0DB8:0:0::C"])(
  "forwards signed client %s, gateway host, browser headers, body and all cookies",
  async (client) => {
    const path = "/studio/auth/one-tap/finish?x=1&x=2";
    const body = JSON.stringify({ label: "测试" });
    const browser = {
      cookie,
      origin: studioPreview,
      referer: studioPreview + "/studio/",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    };
    const seen =
      vi.fn<
        (
          method: string | undefined,
          path: string | undefined,
          headers: IncomingMessage["headers"],
          body: string,
        ) => void
      >();
    using gateway = await productionFixture(
      flags,
      options,
      async (req, res) => {
        seen(req.method, req.url, req.headers, await text(req));
        res.writeHead(201).end();
      },
      chain,
    );
    const req = gateway.start(
      path,
      {
        ...router(path, "POST", client),
        ...browser,
        "x-od-public-origin": "https://wrong.invalid",
        "x-forwarded-port": "1234",
        "x-real-ip": "192.0.2.9",
      },
      "POST",
    );
    const result = once(req, "response");
    req.end(body);
    const [response] = (await result) as [IncomingMessage];
    response.resume();
    expect(response.statusCode).toBe(201);
    expect(seen).toHaveBeenCalledWith(
      "POST",
      path,
      expect.objectContaining({
        ...browser,
        host,
        "x-forwarded-host": host,
        "x-forwarded-for": client,
        "x-forwarded-port": "443",
        "x-real-ip": client,
        "x-od-public-origin": studioPreview,
      }),
      body,
    );
    for (const key of [
      clientHeader,
      signatureHeader,
      "x-od-studio-hop",
      "x-original-uri",
      "cf-connecting-ip",
    ])
      expect(seen.mock.calls[0]![2]).not.toHaveProperty(key);
  },
);

it("rejects direct clients, mismatched routes and forged hops before reaching OpenGame", async () => {
  const seen = vi.fn<() => void>();
  using gateway = await productionFixture(
    flags,
    options,
    (_, res) => {
      seen();
      res.end();
    },
    chain,
  );
  const path = "/studio/";
  expect((await gateway.read(path, { host })).status).toBe(403);
  for (const extra of [
    { host: publicHost },
    { "x-forwarded-host": host },
    { "x-forwarded-proto": "http" },
    { "x-original-uri": "/studio" },
    { "x-od-studio-hop": "0" },
    { "cf-connecting-ip": "192.0.2.1" },
    { "x-forwarded-for": worker + ", 172.64.32.10, 192.0.2.1" },
    { "x-forwarded-for": worker + ", 192.0.2.1, 10.10.0.2" },
    { "x-forwarded-for": "192.0.2.1, 172.64.32.10, 10.10.0.2", "cf-connecting-ip": "192.0.2.1" },
  ]) {
    expect((await gateway.read(path, { ...router(path), ...extra })).status).toBe(403);
  }
  for (const other of [
    "/",
    "/studios/game",
    "/studio/../api",
    "/studio//auth/callback",
    "/studio/auth//callback",
    "/studio/%61uth/%2fcallback",
    "/studio/%2e%2e/auth",
    "/studio/api/files/nested%2F..%2Fsecret",
    "/studio/%252e%252e/escape",
    "/studio/api/files/nested%252Ftest",
    "/studio/api/files/bad%2",
    "/studio/api/files/bad%00",
    "/studio%2fapi",
    "/studio-other",
    "/motion",
    "/__od/registry",
  ])
    expect((await gateway.read(other, router(other))).status).toBe(400);
  gateway.drain();
  expect((await gateway.read(path, router(path))).status).toBe(503);
  expect(seen).not.toHaveBeenCalled();
});

it.each([undefined, "", "wrong"])(
  "refuses to start without a valid sm signing key (%s)",
  (value) => {
    vi.stubEnv("OD_STUDIO_ROUTER_SIGNING_KEY", value);
    expect(readProductionSite).toThrow("Invalid OD_STUDIO_ROUTER_SIGNING_KEY");
  },
);

it("authenticates the Router independently of the shared Worker address", async () => {
  const seen = vi.fn<() => void>();
  using gateway = await productionFixture(
    flags,
    options,
    (_, res) => {
      seen();
      res.end();
    },
    chain,
  );
  const path = "/studio/auth/session?from=%2Fstudio";
  const original = router(path);
  const unsigned = { ...original };
  Reflect.deleteProperty(unsigned, signatureHeader);
  expect((await gateway.read(path, unsigned)).status).toBe(403);
  const missingIp = { ...original };
  Reflect.deleteProperty(missingIp, clientHeader);
  expect((await gateway.read(path, missingIp)).status).toBe(403);
  expect((await gateway.read(path, { ...original, [clientHeader]: "203.0.113.33" })).status).toBe(
    403,
  );
  for (const client of [
    "",
    "bad",
    "fe80::1%eth0",
    "[::1]",
    "203.0.113.32:80",
    clientIp + ", " + clientIp,
  ]) {
    expect((await gateway.read(path, router(path, "GET", client))).status).toBe(403);
  }
  for (const invalid of [
    signature(path, "GET", randomBytes(32)),
    signature(path, "GET", signingKey, -120),
    signature(path, "GET", signingKey, 120),
    signature(path, "POST"),
    signature(path + "1", "GET"),
    original[signatureHeader] + "," + original[signatureHeader],
  ]) {
    expect((await gateway.read(path, { ...original, [signatureHeader]: invalid })).status).toBe(
      403,
    );
  }
  expect(seen).not.toHaveBeenCalled();
  expect((await gateway.read(path, original)).status).toBe(200);
  expect((await gateway.read(path, original)).status).toBe(403);
  expect(seen).toHaveBeenCalledExactlyOnceWith();
});

it("preserves encoded project file writes and reads on the original request target", async () => {
  const root = "/studio/api/projects/demo/";
  const saved = new Map<string, string>();
  const targets: string[] = [];
  using gateway = await productionFixture(
    flags,
    options,
    async (req, res) => {
      const url = req.url!;
      targets.push(url);
      if (req.headers.cookie !== cookie) {
        res.writeHead(401).end();
        return;
      }
      if (req.method === "GET") {
        res.end(saved.get(url.slice(url.indexOf("=") + 1)));
        return;
      }
      saved.set(url.slice(url.lastIndexOf("/") + 1), await text(req));
      res.writeHead(204).end();
    },
    chain,
  );
  for (const name of [
    "compositions%2Fsub.html",
    "parts%2fsub%2fscene%201.html",
    "%E5%B8%83%E5%B1%80%2Ffile%23a.html",
    "index.html",
  ]) {
    for (const [method, endpoint] of [
      ["PUT", "files/"],
      ["POST", "edits/"],
    ] as const) {
      const path = root + endpoint + name;
      expect(
        (await gateway.read(path, { ...router(path, method), cookie: "" }, method)).status,
      ).toBe(401);
      const req = gateway.start(path, router(path, method), method);
      const received = once(req, "response");
      const body = method + " " + name;
      req.end(body);
      const [res] = (await received) as [IncomingMessage];
      res.resume();
      expect(res.statusCode).toBe(204);
      const read = root + "file-source?path=" + name;
      expect((await gateway.read(read, router(read))).body).toBe(body);
      expect(targets.slice(-3)).toEqual([path, path, read]);
    }
  }
});

function navigation(path: string) {
  return {
    ...router(path),
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
  };
}

it.each([
  "/studio/auth/callback",
  "/studio/auth/legacy-handoff/start",
  "/studio/auth/legacy-handoff/complete",
  "/studio/%61uth/callback",
  "/studio/a%75%74h/legacy-handoff/complete",
  "/studio/%61%75%74%68/%63allback",
])("does not replay a slow Studio auth navigation to %s", async (path) => {
  const target = path + "?state=fixture%2F1";
  const pending = Promise.withResolvers<ServerResponse>();
  const paths: string[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    using gateway = await productionFixture(
      flags,
      options,
      (req, response) => {
        paths.push(req.url!);
        if (paths.length === 1) pending.resolve(response);
        else response.writeHead(409).end();
      },
      chain,
    );
    const result = gateway.read(target, navigation(target));
    const upstream = await pending.promise;
    vi.advanceTimersByTime(6100);
    upstream.writeHead(302, { location: "/studio/" }).end();
    expect((await result).status).toBe(302);
    expect(paths).toEqual([target]);
  } finally {
    vi.useRealTimers();
  }
});

it("does not replay encoded auth on a reset of a reused connection", async () => {
  const sockets = new Set();
  const paths: string[] = [];
  using gateway = await productionFixture(
    flags,
    options,
    (req, res) => {
      sockets.add(req.socket);
      if (req.url === "/studio/") return res.end("warm");
      paths.push(req.url!);
      req.socket.destroy();
    },
    chain,
  );
  await gateway.read("/studio/", router("/studio/"));
  const path = "/studio/%61uth/callback?code=fixture";
  expect((await gateway.read(path, navigation(path))).status).toBe(502);
  expect(paths).toEqual([path]);
  expect(sockets.size).toBe(1);
});

it.each(["/studio/author", "/studio/Auth/callback", "/studio/%41uth/callback", "/studio/motion"])(
  "retries a slow non-auth Studio navigation on a fresh socket at %s",
  async (path) => {
    const started = Promise.withResolvers<void>();
    const sockets = new Set();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      using gateway = await productionFixture(
        flags,
        options,
        (req, res) => {
          sockets.add(req.socket);
          if (sockets.size === 1) started.resolve();
          else res.end("retried");
        },
        chain,
      );
      const result = gateway.read(path, navigation(path));
      await started.promise;
      vi.advanceTimersByTime(5000);
      expect((await result).body).toBe("retried");
      expect(sockets.size).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

const sameSite = "https://open-design.powerformer.net";
const sameKey = randomBytes(32);
function sameZone(path: string, ip = clientIp, method = "GET") {
  return {
    ...router(path, method),
    "x-forwarded-host": new URL(sameSite).host,
    "x-forwarded-for": ip + ", 172.64.32.10, 10.10.0.2",
    "cf-connecting-ip": ip,
    [clientHeader]: ip,
    [signatureHeader]: signature(path, method, sameKey, 0, ip, sameSite),
  };
}

it("leaves the second Test origin disabled without a separate key", async () => {
  vi.stubEnv("OD_STUDIO_SAME_SITE_SIGNING_KEY", undefined);
  using gateway = await productionFixture(flags, options, (_, res) => res.end(), chain);
  const path = "/studio/";
  expect((await gateway.read(path, sameZone(path))).status).toBe(403);
  for (const value of ["", "wrong", signingKey.toString("hex")]) {
    vi.stubEnv("OD_STUDIO_SAME_SITE_SIGNING_KEY", value);
    expect(readProductionSite).toThrow("Invalid OD_STUDIO_SAME_SITE_SIGNING_KEY");
  }
});

it("keeps the two signed origins and their Cloudflare chains separate per request", async () => {
  vi.stubEnv("OD_STUDIO_SAME_SITE_SIGNING_KEY", sameKey.toString("hex"));
  using gateway = await productionFixture(
    flags,
    options,
    (req, res) => {
      res.end(req.headers["x-od-public-origin"] + " " + req.headers["x-real-ip"]);
    },
    chain,
  );
  const path = "/studio/auth/session?a=%2B&a=2";
  const first = sameZone(path);
  const v6 = "2001:db8::1";
  const replies = await Promise.all([
    gateway.read(path, { ...first, "x-od-public-origin": studioPreview }),
    gateway.read(path, router(path)),
    gateway.read(path, sameZone(path, v6)),
  ]);
  expect(replies.map((r) => r.data.toString())).toEqual([
    sameSite + " " + clientIp,
    studioPreview + " " + clientIp,
    sameSite + " " + v6,
  ]);
  expect((await gateway.read(path, first)).status).toBe(403);
  for (const extra of [
    { [signatureHeader]: signature(path, "GET", signingKey, 0, clientIp, sameSite) },
    { [signatureHeader]: signature(path, "GET", sameKey) },
    { "x-od-studio-hop": "0" },
    { "x-forwarded-host": publicHost },
    { "x-forwarded-for": clientIp + ", 172.64.32.10, 192.0.2.1" },
    { "x-forwarded-for": clientIp + ", 192.0.2.1, 10.10.0.2" },
  ])
    expect((await gateway.read(path, { ...sameZone(path), ...extra })).status).toBe(403);
  expect((await gateway.read(path, sameZone(path, worker))).body).toBe(sameSite + " " + worker);
  const assets = "/studio-assets/game.js";
  expect((await gateway.read(assets, sameZone(assets))).status).toBe(403);
});

function status(request: ClientRequest) {
  return new Promise<number | undefined>((resolve, reject) => {
    request.once("error", reject);
    request.once("upgrade", (reply, socket) => {
      socket.destroy();
      resolve(reply.statusCode);
    });
    request.once("response", (reply) => {
      reply.resume();
      resolve(reply.statusCode);
    });
    request.end();
  });
}

describe("same-zone Test Studio", () => {
  beforeEach(() => {
    vi.stubEnv("OD_STUDIO_SAME_SITE_SIGNING_KEY", sameKey.toString("hex"));
  });

  it("requires a fresh proof and the complete trusted suffix but uses only the signed visitor", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: unknown[] = [];
    using gateway = await productionFixture(
      flags,
      options,
      (req, res) => {
        const h = req.headers;
        seen.push([
          h["x-forwarded-for"],
          h["x-real-ip"],
          h["cf-connecting-ip"],
          h[signatureHeader],
          h[clientHeader],
        ]);
        res.end();
      },
      chain,
    );
    const path = "/studio/oauth";
    const suffix = "172.64.32.10, 10.10.0.2";
    const other = "192.0.2.1";
    const signedIp = "2A06:98C0:3600:0::103";
    for (const [xff, cf, xffMatches, cfMatches] of [
      [other + ", " + suffix, other, false, false],
      [worker + ", " + suffix, "", true, false],
      [worker + ", " + suffix, undefined, true, false],
      [suffix, worker, false, true],
      [other + ", " + worker + ", " + suffix, worker, true, true],
      ["malformed, " + suffix, "malformed", false, false],
    ] as const) {
      const proof: Record<string, string> = {
        ...sameZone(path, signedIp, "POST"),
        "x-forwarded-for": xff,
        "x-real-ip": other,
        "true-client-ip": other,
      };
      if (cf === undefined) delete proof["cf-connecting-ip"];
      else proof["cf-connecting-ip"] = cf;
      const before = seen.length;
      for (const change of [
        { [signatureHeader]: "invalid" },
        { [clientHeader]: other },
        {
          [signatureHeader]: signature(path, "POST", sameKey, -61, signedIp, sameSite),
        },
      ])
        expect((await gateway.read(path, { ...proof, ...change }, "POST")).status).toBe(403);
      expect(seen).toHaveLength(before);
      warnings.mockClear();
      expect((await gateway.read(path, proof, "POST")).status).toBe(200);
      expect(seen.at(-1)).toEqual([worker, worker, undefined, undefined, undefined]);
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
      expect((await gateway.read(path, proof, "POST")).status).toBe(403);
      expect(seen).toHaveLength(before + 1);
    }
    const before = seen.length;
    for (const invalid of ["0.0.0.0", "::", "::ffff:0.0.0.0", "invalid"])
      expect((await gateway.read(path, sameZone(path, invalid))).status).toBe(403);
    for (const invalid of ["", "10.10.0.2", "192.0.2.1, 10.10.0.2", "172.64.32.10, 192.0.2.1"])
      expect(
        (await gateway.read(path, { ...sameZone(path), "x-forwarded-for": invalid })).status,
      ).toBe(403);
    expect(
      (await gateway.read(path, { ...sameZone(path), forwarded: "for=192.0.2.1" })).status,
    ).toBe(403);
    const missing: Record<string, string> = sameZone(path);
    delete missing[signatureHeader];
    expect((await gateway.read(path, missing)).status).toBe(403);
    expect(seen).toHaveLength(before);
  });

  it("forwards the signed Test visitor on all methods, streams and upgrades", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const forged = "198.51.100.42";
    const paths = [
      "/",
      "/oauth",
      "/mcp",
      "/cloud-api/projects",
      "/cloud-api/super-agent/uploads",
      "/api/payment/webhook",
    ];
    const methods = [
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
      "SSE",
      "WebSocket",
    ];
    const seen: IncomingMessage[] = [];
    using site = await productionFixture(
      flags,
      options,
      (req, res) => {
        seen.push(req);
        if (req.headers.accept === "text/event-stream")
          res.writeHead(200, { "content-type": "text/event-stream" }).end("data: ok\n\n");
        else res.end();
      },
      chain,
    );
    site.upstreamServer.on("upgrade", (req, socket) => {
      seen.push(req);
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
    });
    for (const path of paths) {
      const target = "/studio" + path;
      for (const kind of methods) {
        const upgrade = kind === "WebSocket";
        const method = upgrade || kind === "SSE" ? "GET" : kind;
        for (const ip of ["172.65.1.2", "2a06:98c0:3600::103", "203.0.113.7"]) {
          for (const report of [ip, forged, undefined, "malformed"]) {
            const headers: Record<string, string> = {
              ...sameZone(target, ip, method),
              "x-forwarded-for": forged + ", " + ip + ", 172.64.32.10, 10.10.0.2",
              "x-real-ip": forged,
              "true-client-ip": forged,
              "cf-connecting-ipv6": forged,
              "x-forwarded-client-ip": forged,
              ...(kind === "SSE" && { accept: "text/event-stream" }),
              ...(upgrade && { connection: "Upgrade", upgrade: "websocket" }),
            };
            if (report === undefined) delete headers["cf-connecting-ip"];
            else headers["cf-connecting-ip"] = report;
            const previous = seen.length;
            const code = await status(site.start(target, headers, method));
            expect([code, seen.length - previous]).toEqual([upgrade ? 101 : 200, 1]);
            const received = seen.at(-1)!;
            expect(received.headers["x-od-public-origin"]).toBe(sameSite);
            expect(received.url).toBe(target);
            expect(received.method).toBe(method);
            expect(received.headersDistinct["x-forwarded-for"]).toEqual([ip]);
            expect(received.headersDistinct["x-real-ip"]).toEqual([ip]);
            for (const name of [
              "cf-connecting-ip",
              "true-client-ip",
              "forwarded",
              "cf-connecting-ipv6",
              "x-forwarded-client-ip",
              "x-od-studio-client-ip",
              "x-od-studio-signature",
            ])
              expect(received.headers[name]).toBeUndefined();
          }
        }
      }
    }
  }, 20000);

  it("rejects a valid proof over an untrusted ingress socket", async () => {
    const proxyChain = "192.0.2.0/24;10.10.0.0/24;172.64.0.0/13";
    vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...config, proxyChain }));
    using gateway = await productionFixture(flags, options, undefined, proxyChain);
    const seen = vi.fn<() => void>();
    gateway.upstreamServer.on("request", seen);
    expect((await gateway.read("/studio/", sameZone("/studio/"))).status).toBe(403);
    expect(seen).not.toHaveBeenCalled();
  });
  const asset = "/studio/editor-assets/App-CO-Hr2Wy.js";
  const immutable = "public, max-age=31536000, immutable";
  const cdn = {
    "CDN-Cache-Control": "public, max-age=3600",
    "Cloudflare-CDN-Cache-Control": "public, max-age=3600",
    "Surrogate-Control": "max-age=3600",
  };

  it.each([
    ["GET", asset, 200, "text/javascript; charset=utf-8"],
    ["HEAD", asset + "?v=1", 200, "application/javascript"],
    ["GET", "/studio/editor-assets/App-CCca-hyU.css", 304, undefined],
    ["HEAD", asset, 304, "text/javascript"],
    ["GET", "/studio/editor-assets/Font-DFgc51Nt.woff2", 206, "font/woff2"],
    ["GET", "/studio/editor-assets/image-a1b2_c3d.webp", 200, "image/webp"],
  ] as const)(
    "retains browser caching for %s %s (%i) and disables CDN caching",
    async (method, target, code, type) => {
      using site = await productionFixture(
        flags,
        options,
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
        chain,
      );
      const reply = await site.read(
        target,
        {
          ...sameZone(target, clientIp, method),
        },
        method,
      );
      expect(reply.status).toBe(code);
      expect(reply.headers).toMatchObject({
        "cache-control": immutable,
        "cdn-cache-control": "no-store",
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
      options,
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
      chain,
    );
    async function check(target: string, expected: number, method = "GET") {
      const reply = await site.read(
        target,
        {
          ...sameZone(target, clientIp, method),
        },
        method,
      );
      expect(reply.status).toBe(expected);
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(reply.headers["cdn-cache-control"]).toBeUndefined();
      expect(reply.headers["cloudflare-cdn-cache-control"]).toBeUndefined();
    }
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
    ])
      await check(target, 200);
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

  it("prevents an upgraded Studio connection from inheriting asset cache directives", async () => {
    using site = await productionFixture(flags, options, undefined, chain);
    site.upstreamServer.once("upgrade", (_, socket) => {
      socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
          "Cache-Control: public, immutable\r\nCDN-Cache-Control: public\r\n\r\n",
      );
    });
    const req = site.start(asset, {
      ...sameZone(asset),
      connection: "Upgrade",
      upgrade: "websocket",
    });
    const upgraded = once(req, "upgrade");
    req.end();
    const [reply, socket] = await upgraded;
    socket.destroy();
    expect(reply.statusCode).toBe(101);
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.headers["cdn-cache-control"]).toBeUndefined();
  });
});
