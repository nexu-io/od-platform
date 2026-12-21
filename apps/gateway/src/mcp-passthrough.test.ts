import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { productionOrigin } from "../../../registry/production-site.ts";
import {
  direct,
  productionFixture,
  siteUpstream,
} from "../../../scripts/lib/production-site-fixture.ts";

vi.mock(import("./env.ts"), async (original) => ({
  ...(await original()),
  observationEnv: "test" as const,
}));

const onlySite = { forward: true, motion: false, game: false };
const host = new URL(productionOrigin).host;
const accept = "text/event-stream";
const session = { "mcp-session-id": "fixture", "mcp-protocol-version": "2025-11-25" };

const chain = direct + ";192.0.2.0/24";
const edge = {
  "x-forwarded-for": "192.0.2.20, 192.0.2.10",
  "cf-connecting-ip": "192.0.2.20",
  "x-real-ip": "unverified",
  forwarded: "for=unverified",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("distinguishes an unverified MCP client from an untrusted proxy", async () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const seen: IncomingMessage[] = [];
  using site = await productionFixture(
    onlySite,
    undefined,
    (req, res) => {
      seen.push(req);
      res.end();
    },
    chain,
  );
  for (const [forwarded, reason, kind] of [
    ["192.0.2.10", "invalid_client", "missing"],
    ["unknown, 192.0.2.10", "invalid_client", "malformed"],
    ["203.0.113.7, 192.0.2.10", "conflicting_client", "ipv4"],
    [edge["x-forwarded-for"], "proxy_range", "ipv4"],
  ] as const) {
    const reply = await site.read("/mcp", { ...edge, "x-forwarded-for": forwarded });
    expect(reply.status).toBe(200);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toEqual({
      event: "game_unknown_client_ip",
      total: seen.length,
      request_id: reply.headers["x-od-request-id"],
      reason,
      hop: "client",
      hop_class: kind,
      ...(reason === "proxy_range" && { cf_report: "matched" }),
    });
    const req = seen.at(-1)!;
    expect(req.headers["x-forwarded-proto"]).toBe("https");
    for (const key of Object.keys(edge)) expect(req.headers[key]).toBeUndefined();
  }
  const ip = "203.0.113.7";
  expect(
    (
      await site.read("/mcp", {
        ...edge,
        "x-forwarded-for": ip + ", 192.0.2.10",
        "cf-connecting-ip": ip,
      })
    ).status,
  ).toBe(200);
  expect(seen.at(-1)?.headers).toMatchObject({ "x-forwarded-for": ip, "x-real-ip": ip });
  for (const forwarded of ["", ip, ip + ", 198.51.100.6"])
    expect((await site.read("/mcp", { "x-forwarded-for": forwarded })).status).toBe(400);
  expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toMatchObject({
    reason: "proxy_chain",
  });
  expect(seen).toHaveLength(5);
});

it("keeps IP rejection outside exact passthrough MCP HTTP requests", async () => {
  using site = await productionFixture(onlySite, undefined, undefined, chain);
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const path of ["/", "/mcp/", "/mcp-ui", "/mcp/tools", "/oauth/token", "/motion/_svc/mcp"]) {
    const reply = await site.read(path, edge);
    expect(reply.status).toBe(400);
    expect(JSON.parse(String(warnings.mock.calls.at(-1)?.[0]))).toMatchObject({
      reason: "proxy_range",
      hop: "client",
      hop_class: "ipv4",
      request_id: reply.headers["x-od-request-id"],
    });
  }
  expect((await site.read("/mcp", edge, "PUT")).status).toBe(400);
  expect((await site.read("/mcp", { ...edge, host: "other.example" })).status).toBe(400);
  expect(
    (await site.read("/mcp", { ...edge, connection: "Upgrade", upgrade: "websocket" })).status,
  ).toBe(400);
  using mounted = await productionFixture({ ...onlySite, game: true }, undefined, undefined, chain);
  expect((await mounted.read("/mcp", edge)).status).toBe(400);
  using untrusted = await productionFixture(
    onlySite,
    undefined,
    undefined,
    "10.0.0.0/8;192.0.2.0/24",
  );
  expect((await untrusted.read("/mcp", edge)).status).toBe(400);
});

it("leaves sessionless GET errors and challenges to Game", async () => {
  using game = await siteUpstream((req, res) => {
    if (req.headers.authorization)
      res.writeHead(400, { "content-type": "application/json" }).end('{"error":"missing session"}');
    else res.writeHead(401, { "www-authenticate": "Bearer" }).end();
  });
  using site = await productionFixture(onlySite, undefined, game, chain);
  for (const headers of [{ accept }, { accept, authorization: "Bearer fixture" }]) {
    const original = await game.directRead(host, "/mcp", { ...edge, ...headers });
    const via = await site.read("/mcp", { ...edge, ...headers });
    expect(via.status).toBe(original.status);
    expect(via.body).toBe(original.body);
    expect(via.headers["www-authenticate"]).toBe(original.headers["www-authenticate"]);
  }
});

it("keeps the MCP stream open across POST and DELETE and preserves the resume cursor", async () => {
  const stream = Promise.withResolvers<ServerResponse>();
  const path = "/mcp?a=%2F&a=+";
  const seen: IncomingMessage[] = [];
  using site = await productionFixture(
    onlySite,
    undefined,
    (req, res) => {
      seen.push(req);
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": accept, ...session });
        res.flushHeaders();
        stream.resolve(res);
      } else if (req.method === "POST") {
        void text(req).then((body) => res.writeHead(200, session).end(body));
      } else res.writeHead(204).end();
    },
    chain,
  );
  const get = site.start(path, { ...edge, accept, ...session, "last-event-id": "42" });
  const opened = once(get, "response") as Promise<[IncomingMessage]>;
  get.end();
  const [response] = await opened;
  expect(response.statusCode).toBe(200);
  expect(response.headers).toMatchObject({ "content-type": accept, ...session });
  const upstream = await stream.promise;
  response.setEncoding("utf8");
  async function receive(frame: string) {
    const next = once(response, "data");
    upstream.write(frame);
    expect(await next).toEqual([frame]);
  }
  await receive(": connected\n\n");
  const post = site.start(
    path,
    {
      ...edge,
      ...session,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    "POST",
  );
  const result = once(post, "response") as Promise<[IncomingMessage]>;
  const ping = '{"jsonrpc":"2.0","id":1,"method":"ping"}';
  post.end(ping);
  const [reply] = await result;
  expect(reply.headers).toMatchObject(session);
  expect(await text(reply)).toBe(ping);
  await receive("id: 43\ndata: {}\n\n");
  expect((await site.read(path, { ...edge, ...session }, "DELETE")).status).toBe(204);
  expect(seen.map((req) => req.method)).toEqual(["GET", "POST", "DELETE"]);
  for (const req of seen) {
    expect(req.url).toBe(path);
    for (const key of Object.keys(edge)) expect(req.headers[key]).toBeUndefined();
    expect(req.headers).toMatchObject({ host, ...session });
  }
  expect(seen[0]?.headers).toMatchObject({ accept, "last-event-id": "42" });
  const closed = once(upstream, "close");
  response.destroy();
  await closed;
});
