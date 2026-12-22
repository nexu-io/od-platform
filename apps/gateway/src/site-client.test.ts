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

it("rejects ALB and non-Cloudflare proxy clients but accepts public Cloudflare exits", async () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const seen: string[] = [];
  using site = await productionFixture(
    forward,
    undefined,
    (req, res) => {
      seen.push(String(req.headers["x-forwarded-for"]));
      res.end();
    },
    chain,
  );
  for (const ip of ["127.0.0.1", "192.0.2.1"]) {
    expect((await site.read("/", headers(ip))).status).toBe(400);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toMatchObject({
      reason: "proxy_range",
      hop: "client",
      cf_report: "matched",
    });
  }
  expect(seen).toEqual([]);
  expect((await site.read("/oauth", headers(worker), "POST")).status).toBe(200);
  expect(seen).toEqual([worker]);
});

it("samples mounted client failures without adding response headers", async () => {
  using warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  using site = await productionFixture({ ...forward, motion: true }, undefined, undefined, chain);
  for (const path of ["/motion", "/motion/_svc/auth/login"]) {
    const reply = await site.read(path, headers("invalid"));
    expect(reply.status).toBe(400);
    expect(reply.headers["x-od-request-id"]).toBeUndefined();
  }
  expect(warnings.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    {
      event: "site_request_rejected",
      status: 400,
      request_id: expect.any(String),
      reason: "invalid_client",
      hop: "client",
      hop_class: "malformed",
    },
  ]);
});

it("keeps strict resolution outside two-hop Cloudflare passthrough", async () => {
  const client = headers(worker);
  using site = await productionFixture(forward, undefined, undefined, chain);
  expect((await site.read("/", headers(worker, "192.0.2.1"))).status).toBe(400);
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
  expect((await site.read("/", { "x-forwarded-for": worker + ", " + edge })).status).toBe(200);
  expect(warnings.mock.calls.map(([line]) => JSON.parse(String(line)))).toMatchObject([
    { reason: "proxy_chain", hop: "socket", hop_class: "ipv4" },
    { reason: "proxy_chain", hop: "forwarded", hop_class: "missing" },
    {
      reason: "missing_report",
      hop: "client",
      hop_class: "cloudflare_ipv6",
      cf_report: "missing",
      forwarded: "edge",
    },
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
    [worker + ", " + edge, "conflicting_client", "client", "cloudflare_ipv6"],
  ] as const) {
    const reply = await site.read("/", {
      "x-forwarded-for": xff,
      "cf-connecting-ip": "203.0.113.9",
    });
    expect(reply.status).toBe(hop === "client" ? 200 : 400);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toEqual({
      ...(hop === "client"
        ? { event: "game_unknown_client_ip", total: warnings.mock.calls.length }
        : {
            event: "site_request_rejected",
            status: 400,
            request_id: reply.headers["x-od-request-id"],
          }),
      reason,
      hop,
      hop_class: kind,
      ...(hop === "client" && { cf_report: "conflicting", forwarded: "edge" }),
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

it("forwards an OAuth POST from a Cloudflare IPv6 client", async () => {
  const send = vi.fn<RequestListener>((req, res) => res.end(req.headers["x-forwarded-for"]));
  using site = await productionFixture(forward, undefined, send, chain);
  const reply = await site.read("/oauth", headers(worker), "POST");
  expect([reply.status, send.mock.calls.length, reply.body]).toEqual([200, 1, worker]);
});

it("uses only the validated edge when client evidence is unusable", async () => {
  observation.mockReturnValue("test");
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const via = "2a06:98c0::2";
  using site = await productionFixture(
    forward,
    undefined,
    (req, res) => res.end(req.headers["x-forwarded-for"]),
    chain,
  );
  for (const value of ["", "garbage", "::", "::ffff:0.0.0.0", "0.0.0.0", "fe80::1%lo"]) {
    const reply = await site.read("/oauth", headers(value, "2A06:98C0:0::2"), "POST");
    expect(reply.body).toBe(via);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toMatchObject({
      event: "game_unknown_client_ip",
      forwarded: "edge",
      reason: "invalid_client",
      request_id: reply.headers["x-od-request-id"],
    });
  }
});

it.each(["GET", "HEAD"])("passes %s body bytes through from Cloudflare", async (method) => {
  const seen: string[] = [];
  using site = await productionFixture(
    forward,
    undefined,
    (req, res) => {
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => seen.push(chunk));
      req.on("end", () => res.end());
    },
    chain,
  );
  for (const extra of [{ "content-length": "1" }, { "transfer-encoding": "chunked" }] as const) {
    const request = site.start("/", { ...headers(worker), ...extra }, method);
    expect(await responseStatus(request, "x")).toBe(200);
  }
  expect(seen).toEqual(["x", "x"]);
});

it("accepts an empty WebSocket handshake but rejects framed payloads and untrusted edges", async () => {
  using site = await productionFixture(forward, undefined, undefined, chain);
  const seen: IncomingMessage[] = [];
  site.upstreamServer.on("upgrade", (req, socket) => {
    seen.push(req);
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  const upgrade = { ...headers(worker), connection: "Upgrade", upgrade: "websocket" };
  expect((await site.read("/oauth", { ...upgrade, "content-length": "0" })).status).toBe(403);
  for (const extra of [
    { "content-length": "1" },
    { "transfer-encoding": "chunked" },
    headers(worker, "203.0.113.5"),
  ] as const)
    expect((await site.read("/oauth", { ...upgrade, ...extra })).status).toBe(400);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.headers["x-forwarded-for"]).toBe(worker);
  expect(seen[0]?.headers["content-length"]).toBeUndefined();
});

it.each(["/motion", "/"])("preserves the 400 response at %s if the warning fails", async (path) => {
  using site = await productionFixture({ ...forward, motion: true }, undefined, undefined, chain);
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {
    throw new Error("warning unavailable");
  });
  const reply = await site.read(path, headers("invalid"));
  expect(warn).toHaveBeenCalledTimes(1);
  expect([reply.status, reply.body, reply.headers["cache-control"]]).toEqual([400, "", undefined]);
  expect(typeof reply.headers["x-od-request-id"]).toBe(path === "/" ? "string" : "undefined");
});
