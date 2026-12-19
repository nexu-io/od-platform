import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { ClientRequest, maxHeaderSize, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";
import { productionFixture, siteUpstream } from "../../../scripts/lib/production-site-fixture.ts";
import { productionOrigin } from "../../../registry/production-site.ts";

const onlySite = { forward: true, motion: false, game: false };
const host = new URL(productionOrigin).host;
const mib = 1024 * 1024;
const upgrade = { connection: "Upgrade", upgrade: "websocket" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("passes long raw paths and queries to the same handler as a direct request", async () => {
  using game = await siteUpstream((req, res) => res.writeHead(404).end(req.url));
  using site = await productionFixture(onlySite, undefined, game);
  for (const size of [8192, 8193, 16_000, maxHeaderSize - 256, maxHeaderSize - 128]) {
    for (const prefix of ["/studios/game/", "/studios/game/?q=%2F&x=+&x="]) {
      const target = prefix.padEnd(size, "a");
      const direct = await game.directRead(host, target);
      const result = await site.read(target);
      expect(result.status).toBe(404);
      expect(result.data.equals(direct.data)).toBe(true);
    }
  }
  const long = "/".padEnd(8193, "x");
  expect((await site.read(long, { host: "invalid.test" })).status).toBe(400);
  expect((await site.read(long + "/%72eadyz")).status).toBe(400);
  using mounted = await productionFixture({ ...onlySite, game: true });
  expect((await mounted.read(long)).status).toBe(414);
});

it("fits the last target accepted by a direct listener behind the ALB", async () => {
  const headers = {
    "x-forwarded-proto": "https",
    "x-forwarded-port": "443",
    cookie: "session=" + "x".repeat(512),
  };
  using game = await siteUpstream((req, res) =>
    res.end(
      [
        req.headers.host,
        req.headers["x-forwarded-proto"],
        req.headers["x-forwarded-for"],
        req.headers.cookie,
      ].join(" "),
    ),
  );
  using site = await productionFixture(onlySite, undefined, game);
  let low = 8192;
  let high = maxHeaderSize;
  while (high - low > 1) {
    const size = Math.floor((low + high) / 2);
    if ((await game.directRead(host, "/".padEnd(size, "a"), headers)).status === 200) low = size;
    else high = size;
  }
  const target = "/".padEnd(low, "a");
  const direct = await game.directRead(host, target, headers);
  const via = await site.read(target, headers);
  expect(direct.status).toBe(200);
  expect(via.status).toBe(direct.status);
  expect(via.body).toBe(direct.body);
  expect((await site.read(target + "a", headers)).status).toBe(431);
});

it("keeps Node's overflow status and supplies a readable error for HTTP and upgrades", async () => {
  using game = await siteUpstream((_, res) => res.end());
  using site = await productionFixture(onlySite, undefined, game);
  const path = "/".padEnd(16 * 1024, "a");
  const direct = await game.directRead(host, path);
  expect(direct.status).toBe(431);
  for (const headers of [{}, upgrade]) {
    const result = await site.read(path, headers);
    expect(result.status).toBe(direct.status);
    expect(result.body).toBe("Request Header Fields Too Large");
  }
});

it.each([414, 431])(
  "retains Game's %i body and supplies a fallback only when empty",
  async (status) => {
    using site = await productionFixture(onlySite, undefined, (req, res) => {
      res.writeHead(status, { "Content-Type": "text/html" });
      if (req.url === "/full") res.write("<p>Game</p>");
      res.end();
    });
    const full = await site.read("/full");
    expect(full.status).toBe(status);
    expect(full.body).toBe("<p>Game</p>");
    expect(full.headers["content-type"]).toBe("text/html");
    const empty = await site.read("/empty");
    expect(empty.status).toBe(status);
    expect(empty.body.length).toBeGreaterThan(0);
    expect((await site.read("/empty", {}, "HEAD")).body).toBe("");
  },
);

it("propagates backpressure from a slow reader during a 50 MiB upload", async () => {
  const first = Promise.withResolvers<void>();
  let received = 0;
  let sent = 0;
  let ahead = 0;
  using site = await productionFixture(onlySite, undefined, (req, res) => {
    req.on("data", (chunk: Buffer) => {
      received += chunk.length;
      first.resolve();
      req.pause();
      setImmediate(() => req.resume());
    });
    req.on("end", () => res.end(String(received)));
  });
  const size = 50 * mib;
  const upload = site.start(
    "/cloud-api/super-agent/uploads",
    { "content-length": String(size) },
    "POST",
  );
  const result = once(upload, "response") as Promise<[IncomingMessage]>;
  const block = Buffer.alloc(64 * 1024, 42);
  while (sent < size) {
    sent += block.length;
    if (!upload.write(block)) await once(upload, "drain");
    if (sent === block.length) await first.promise;
    ahead = Math.max(ahead, sent - received);
  }
  upload.end();
  expect(await text((await result)[0])).toBe(String(size));
  expect(ahead).toBeLessThan(size / 2);
}, 15000);

it("returns an upstream upload rejection before the client starts sending the body", async () => {
  using site = await productionFixture(onlySite, undefined, (_, res) => {
    res.writeHead(413, { "content-type": "application/json" }).end('{"error":"too large"}');
  });
  const upload = site.start(
    "/cloud-api/super-agent/uploads",
    { "content-length": String(50 * mib + 1) },
    "POST",
  );
  const result = once(upload, "response") as Promise<[IncomingMessage]>;
  upload.flushHeaders();
  const [response] = await result;
  expect(response.statusCode).toBe(413);
  expect(await text(response)).toBe('{"error":"too large"}');
  upload.destroy();
});

it("streams a 50 MiB download and preserves satisfiable and unsatisfiable ranges", async () => {
  const block = Buffer.alloc(mib, 23);
  const size = 50 * mib;
  using site = await productionFixture(onlySite, undefined, (req, res) => {
    if (req.headers.range === "bytes=10-13") {
      res.writeHead(206, { "Content-Range": "bytes 10-13/" + size }).end(block.subarray(10, 14));
    } else if (req.headers.range) {
      res.writeHead(416, { "Content-Range": "bytes */" + size }).end();
    } else {
      res.writeHead(200, { "Content-Length": size });
      Readable.from(Array<Buffer>(50).fill(block)).pipe(res);
    }
  });
  const req = site.start("/download");
  const result = once(req, "response") as Promise<[IncomingMessage]>;
  req.end();
  const [response] = await result;
  let bytes = 0;
  for await (const chunk of response) bytes += chunk.length;
  expect(bytes).toBe(size);
  const part = await site.read("/download", { range: "bytes=10-13" });
  expect(part.status).toBe(206);
  expect(part.headers["content-range"]).toBe("bytes 10-13/" + size);
  expect(part.data).toEqual(block.subarray(10, 14));
  const outside = await site.read("/download", { range: "bytes=" + size + "-" });
  expect(outside.status).toBe(416);
  expect(outside.headers["content-range"]).toBe("bytes */" + size);
});

it("flushes SSE headers, events and heartbeats before the next write without compression", async () => {
  const ready = Promise.withResolvers<ServerResponse>();
  using site = await productionFixture(onlySite, undefined, (_, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.flushHeaders();
    ready.resolve(res);
  });
  const req = site.start("/cloud-api/super-agent/chats/id/events", {
    accept: "text/event-stream",
    "accept-encoding": "gzip, br",
  });
  const result = once(req, "response") as Promise<[IncomingMessage]>;
  req.end();
  const upstream = await ready.promise;
  expect(upstream.req.headers["accept-encoding"]).toBe("identity");
  const [response] = await result;
  expect(response.headers["content-encoding"]).toBeUndefined();
  expect(response.headers["cache-control"]).toBe("no-store, no-transform");
  expect(response.headers["x-accel-buffering"]).toBe("no");
  response.setEncoding("utf8");
  for (const frame of ["data: first\n\n", ": ping\n\n", "data: second\n\n"]) {
    const next = once(response, "data");
    upstream.write(frame);
    expect(await next).toEqual([frame]);
  }
  upstream.end();
  await once(response, "end");
});

it("allows a silent upstream past 60 and 130 seconds before response headers", async () => {
  const ready = Promise.withResolvers<void>();
  const timeout = vi.spyOn(ClientRequest.prototype, "setTimeout");
  using site = await productionFixture(onlySite, undefined, (_, res) => {
    setTimeout(() => res.end("export"), 131_000);
    ready.resolve();
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = site.read("/export");
  await ready.promise;
  expect(timeout).toHaveBeenCalledWith(3_600_000, expect.any(Function));
  await vi.advanceTimersByTimeAsync(131_000);
  expect((await result).body).toBe("export");
});

it("tunnels traffic both ways after an upgrade on a path longer than 8 KiB", async () => {
  using site = await productionFixture(onlySite);
  const path = "/room/".padEnd(8193, "r");
  const key = randomBytes(16).toString("base64");
  const accept = createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  const ping = Buffer.concat([Buffer.from([0x89, 0x80]), randomBytes(4)]);
  const pong = Buffer.from([0x8a, 0]);
  site.upstreamServer.on("upgrade", (req, peer) => {
    if (req.url !== path || req.headers["sec-websocket-key"] !== key) return peer.destroy();
    peer.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n\r\n",
    );
    peer.once("data", (chunk: Buffer) =>
      peer.write(chunk.equals(ping) ? pong : Buffer.from("invalid")),
    );
    peer.on("end", () => peer.end());
  });
  const req = site.start(path, {
    ...upgrade,
    "sec-websocket-key": key,
    "sec-websocket-version": "13",
  });
  const connected = once(req, "upgrade");
  req.end();
  const [reply, socket] = await connected;
  expect(reply.statusCode).toBe(101);
  expect(reply.headers["sec-websocket-accept"]).toBe(accept);
  const echo = once(socket, "data");
  socket.write(ping);
  expect(await echo).toEqual([pong]);
  socket.destroy();
});
