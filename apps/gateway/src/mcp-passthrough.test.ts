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

const onlySite = { forward: true, motion: false, game: false };
const host = new URL(productionOrigin).host;
const accept = "text/event-stream";
const session = { "mcp-session-id": "fixture", "mcp-protocol-version": "2025-11-25" };

const chain = direct + ";162.158.0.0/15";
const edge = {
  "x-forwarded-for": "162.158.0.20, 162.158.0.10",
  "cf-connecting-ip": "162.158.0.20",
  "x-real-ip": "unverified",
  forwarded: "for=unverified",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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
    expect(req.headers["x-forwarded-for"]).toBe(edge["cf-connecting-ip"]);
    expect(req.headers["x-real-ip"]).toBe(edge["cf-connecting-ip"]);
    expect(req.headers["cf-connecting-ip"]).toBeUndefined();
    expect(req.headers.forwarded).toBeUndefined();
    expect(req.headers).toMatchObject({ host, ...session });
  }
  expect(seen[0]?.headers).toMatchObject({ accept, "last-event-id": "42" });
  const closed = once(upstream, "close");
  response.destroy();
  await closed;
});
