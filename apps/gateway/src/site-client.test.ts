import { once } from "node:events";
import type { ClientRequest, IncomingMessage, RequestListener } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { direct, productionFixture } from "../../../scripts/lib/production-site-fixture.ts";

const observation = vi.hoisted(() => vi.fn<() => "test" | undefined>());
vi.mock(import("./env.ts"), async (original) => ({
  ...(await original()),
  get observationEnv() {
    return observation();
  },
}));

const forward = { forward: true, motion: false, game: false };
const chain = direct + ";162.158.0.0/15,2a06:98c0::/29,192.0.2.0/24";
const edge = "162.158.0.4";
const worker = "2a06:98c0:3600::103";

function headers(ip: string, via = edge) {
  return { "x-forwarded-for": ip + ", " + via, "cf-connecting-ip": ip };
}

async function responseStatus(request: ClientRequest, body?: string) {
  const received = once(request, "response") as Promise<[IncomingMessage]>;
  request.end(body);
  const [reply] = await received;
  reply.resume();
  return reply.statusCode;
}

afterEach(() => {
  observation.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("forwards a corroborated Cloudflare client on the passthrough home page", async () => {
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  using site = await productionFixture(
    forward,
    undefined,
    (req, res) => {
      res.end(
        JSON.stringify([
          req.headers["x-forwarded-for"],
          req.headers["x-real-ip"],
          req.headers["cf-connecting-ip"],
        ]),
      );
    },
    chain,
  );
  for (const ip of [worker, "162.159.1.2"]) {
    const reply = await site.read("/", {
      ...headers(ip, "2a06:98c0::2"),
      "x-forwarded-for": "ignored, " + ip + " , 2a06:98c0::2",
      "user-agent": "WebIsWildBot/1.0",
    });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual([ip, ip, null]);
    expect(logs.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual({
      event: "game_cloudflare_client_ip",
      hop_class: ip === worker ? "cloudflare_ipv6" : "cloudflare_ipv4",
    });
  }
});

it("links the accepted Cloudflare client to the response when observation is enabled", async () => {
  observation.mockReturnValue("test");
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  using site = await productionFixture(forward, undefined, undefined, chain);
  const reply = await site.read("/", headers(worker));
  expect(reply.status).toBe(200);
  const requestId = reply.headers["x-od-request-id"];
  expect(requestId).toEqual(expect.any(String));
  expect(logs.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual({
    event: "game_cloudflare_client_ip",
    hop_class: "cloudflare_ipv6",
    request_id: requestId,
  });
});

it("keeps proxy-range rejection outside corroborated public HTML reads", async () => {
  using site = await productionFixture(forward, undefined, undefined, chain);
  const client = headers(worker);
  for (const invalid of [
    { "x-forwarded-for": client["x-forwarded-for"] },
    { ...client, "cf-connecting-ip": edge },
    headers("192.0.2.1"),
    headers(worker, "192.0.2.1"),
    headers("127.0.0.1"),
    { ...client, connection: "Upgrade", upgrade: "websocket" },
  ])
    expect((await site.read("/", invalid)).status).toBe(400);
  for (const path of ["/auth", "/api/game", "/mcp/", "/?download=1"])
    expect((await site.read(path, client)).status).toBe(400);
  expect((await site.read("/", client, "POST")).status).toBe(400);
  using single = await productionFixture(forward, undefined, undefined, direct + ",2a06:98c0::/29");
  expect((await single.read("/", { ...client, "x-forwarded-for": worker })).status).toBe(400);
  for (const flags of [
    { ...forward, game: true },
    { ...forward, motion: true },
  ]) {
    using mounted = await productionFixture(flags, undefined, undefined, chain);
    expect((await mounted.read("/", client)).status).toBe(400);
  }
});

it("keeps the proxy-range check after verifying all three configured hops", async () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  using site = await productionFixture(forward, undefined, undefined, chain + ";162.158.0.0/15");
  const reply = await site.read("/", headers(worker, edge + ", 192.0.2.1"));
  expect(reply.status).toBe(400);
  expect(JSON.parse(String(warnings.mock.calls[0]?.[0]))).toMatchObject({
    reason: "proxy_range",
    hop: "client",
    hop_class: "cloudflare_ipv6",
    cf_report: "matched",
  });
});

it("distinguishes an untrusted socket, missing XFF and missing client report", async () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  using untrusted = await productionFixture(
    forward,
    undefined,
    undefined,
    "192.0.2.0/24;162.158.0.0/15",
  );
  expect((await untrusted.read("/", headers(worker))).status).toBe(400);
  using site = await productionFixture(forward, undefined, undefined, chain);
  const request = site.start("/");
  request.removeHeader("x-forwarded-for");
  expect(await responseStatus(request)).toBe(400);
  expect((await site.read("/", { "x-forwarded-for": worker + ", " + edge })).status).toBe(400);
  expect(warnings.mock.calls.map(([line]) => JSON.parse(String(line)))).toMatchObject([
    { reason: "proxy_chain", hop: "socket", hop_class: "ipv4" },
    { reason: "proxy_chain", hop: "forwarded", hop_class: "missing" },
    { reason: "proxy_range", hop: "client", hop_class: "cloudflare_ipv6", cf_report: "missing" },
  ]);
});

it("classifies failed hops without raw input when detailed observation is off", async () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  using site = await productionFixture(forward, undefined, undefined, chain);
  for (const [xff, reason, hop, kind] of [
    ["", "proxy_chain", "proxy", "empty"],
    ["203.0.113.6, " + edge + ":443", "proxy_chain", "proxy", "malformed"],
    ["203.0.113.6, 2001:db8::2", "proxy_chain", "proxy", "ipv6"],
    [edge, "invalid_client", "client", "missing"],
    ["[2001:db8::1], " + edge, "invalid_client", "client", "malformed"],
    ["::, " + edge, "invalid_client", "client", "unspecified"],
    ["203.0.113.6, " + edge, "conflicting_client", "client", "ipv4"],
    [worker + ", " + edge, "proxy_range", "client", "cloudflare_ipv6"],
  ] as const) {
    const reply = await site.read("/", {
      "x-forwarded-for": xff,
      "cf-connecting-ip": "203.0.113.9",
    });
    expect(reply.status).toBe(400);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toEqual({
      event: "game_unknown_client_ip",
      total: warnings.mock.calls.length,
      reason,
      hop,
      hop_class: kind,
      ...(reason === "proxy_range" && { cf_report: "conflicting" }),
    });
  }
});

it.each(["GET", "HEAD"])(
  "forwards corroborated %s pages with the original query",
  async (method) => {
    const seen: string[] = [];
    using site = await productionFixture(
      forward,
      undefined,
      (req, res) => {
        seen.push(
          [req.method, req.url, req.headers["x-real-ip"], req.headers["x-forwarded-for"]].join(" "),
        );
        res.end();
      },
      chain,
    );
    const pages = [
      "/",
      "/?utm_source=cover&utm_medium=social&utm_campaign=a&utm_content=b&utm_term=c",
      "/explore?ref=a%2Fb&lang=en&ref=c+d",
      "/explore/community",
      "/templates",
      "/game",
      "/game/explore",
      "/studios/game",
      "/studios/game/explore",
    ];
    for (const path of pages)
      expect((await site.read(path, headers(worker), method)).status).toBe(200);
    expect(seen).toEqual(pages.map((path) => [method, path, worker, worker].join(" ")));
  },
);

const protectedRoutes = [
  [
    "embedded login",
    "POST",
    ["begin", "start", "resend", "verify", "status", "password", "complete"].map(
      (action) => "/auth/embedded/" + action,
    ),
  ],
  ["one tap", "POST", ["/auth/one-tap/challenge", "/auth/one-tap", "/auth/one-tap/finish"]],
  ["OAuth registration", "POST", ["/oauth/register"]],
  ["model search", "GET", ["/cloud-api/model-catalog/search", "/motion-api/model-catalog/search"]],
  [
    "tracking",
    "POST",
    ["/motion-api/tracking", "/motion-api/tracking/webmcp", "/cloud-api/tracking/webmcp"],
  ],
  [
    "share tracking",
    "POST",
    ["motion", "design", "game"].map((kind) => "/share/" + kind + "/example/__od_track"),
  ],
  ["guest play", "POST", ["/motion-api/games/g/play", "/cloud-api/games/g/play"]],
  ["feedback", "POST", ["/motion-api/user-feedback"]],
  ["CSP reports", "POST", ["/api/security/csp-report"]],
  ["metrics", "GET", ["/metrics"]],
] as const;

it.each(protectedRoutes)(
  "rejects Cloudflare clients before Game handles %s",
  async (_, method, paths) => {
    const send = vi.fn<RequestListener>((req, res) => res.end());
    using site = await productionFixture(forward, undefined, send, chain);
    for (const path of paths) {
      for (const verb of new Set([method, "GET", "HEAD"])) {
        const reply = await site.read(path, headers(worker), verb);
        expect(reply.status).toBe(400);
      }
    }
    expect(send).not.toHaveBeenCalled();
  },
);

it("keeps unknown, nested, non-document and noncanonical targets out of the page list", async () => {
  const send = vi.fn<RequestListener>((req, res) => res.end());
  using site = await productionFixture(forward, undefined, send, chain);
  for (const path of [
    "/unknown",
    "/explore/unknown",
    "/explore/",
    "/explore.json",
    "/editor/demo",
    "/settings",
    "/api",
    "/cloud-api",
    "/motion-api",
    "/auth",
    "/api/game/games",
    "/motion/_svc/cloud-api/model-catalog/search",
    "/motion/_shell/game/api/game/games",
    "/studios/game/api/game/games",
    "/studios/game/editor/demo",
    "/game/explore/api",
    "/explore/../templates",
    "/%65xplore",
    "//explore",
    "/?page=editor",
    "/explore??lang=en",
    "/explore?utm_source=a&project=p",
    "/explore?raw=1",
    "/explore?%64ownload=1",
  ])
    for (const method of ["GET", "HEAD"])
      expect((await site.read(path, headers(worker), method)).status).toBe(400);
  for (const extra of [
    { accept: "application/json" },
    { accept: "*/*;q=0" },
    { accept: "text/html;q=0" },
    { accept: "text/html, text/event-stream" },
    { range: "bytes=0-1" },
    { "sec-fetch-dest": "script" },
    { "sec-fetch-mode": "cors" },
    { connection: "Upgrade", upgrade: "websocket" },
  ] as const)
    for (const path of ["/", "/explore"])
      expect((await site.read(path, { ...headers(worker), ...extra })).status).toBe(400);
  expect(send).not.toHaveBeenCalled();
});

it.each(["GET", "HEAD"])(
  "accepts an omitted or compatible Accept for a public %s",
  async (method) => {
    using site = await productionFixture(forward, undefined, undefined, chain);
    for (const path of ["/", "/explore"]) {
      const request = site.start(path, headers(worker), method);
      request.removeHeader("accept");
      expect(await responseStatus(request)).toBe(200);
      for (const accept of [
        "*/*",
        "text/*",
        "text/html",
        "text/*;q=0.001",
        "application/json, */*;q=0.5",
        "TEXT/HTML; Q=1.0, text/*;q=0",
        "*/*;q=0, text/*",
      ]) {
        expect((await site.read(path, { ...headers(worker), accept }, method)).status).toBe(200);
      }
    }
  },
);

it("reports why a corroborated Cloudflare client missed the public page exception", async () => {
  observation.mockReturnValue("test");
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const send = vi.fn<RequestListener>((req, res) => res.end());
  using site = await productionFixture(forward, undefined, send, chain);
  for (const [path, accept, reason] of [
    ["/Explore", "*/*", "path"],
    ["/explore?project=private", "text/*", "query"],
    ["/", "application/json", "accept"],
    ["/", "text/event-stream, */*", "accept"],
    ["/", "text/html;q=0, */*", "accept"],
    ["/explore", "*/*, TEXT/HTML; Q = 0.000", "accept"],
    ["/explore", "text/*;q=0, */*", "accept"],
    ["/explore", "text/html;q=invalid, text/*", "accept"],
  ] as const) {
    const reply = await site.read(path, { ...headers(worker), accept });
    expect(reply.status).toBe(400);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toEqual({
      event: "game_unknown_client_ip",
      total: warnings.mock.calls.length,
      reason: "proxy_range",
      hop: "client",
      hop_class: "cloudflare_ipv6",
      cf_report: "matched",
      page_rejection: reason,
      request_id: reply.headers["x-od-request-id"],
    });
  }
  expect(send).not.toHaveBeenCalled();
});

it.each(["GET", "HEAD"])(
  "rejects %s pages carrying a body before contacting Game",
  async (method) => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const send = vi.fn<RequestListener>((req, res) => res.end());
    using site = await productionFixture(forward, undefined, send, chain);
    for (const extra of [{ "content-length": "1" }, { "transfer-encoding": "chunked" }] as const) {
      const request = site.start("/", { ...headers(worker), ...extra }, method);
      expect(await responseStatus(request, "x")).toBe(400);
      expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toMatchObject({
        page_rejection: "body",
      });
    }
    expect(send).not.toHaveBeenCalled();
  },
);
