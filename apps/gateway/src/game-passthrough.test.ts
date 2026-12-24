import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { ClientRequest, maxHeaderSize, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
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

it("strips an untrusted public origin on the ordinary host", async () => {
  using site = await productionFixture(onlySite, undefined, (req, res) =>
    res.end(req.headers["x-od-public-origin"] ?? "absent"),
  );
  expect(
    await site.read("/studio/auth/session", { "x-od-public-origin": "https://open-design.ai" }),
  ).toMatchObject({ status: 200, body: "absent" });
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

it.each([
  ["GET", { accept: "text/html" }],
  ["HEAD", { accept: "text/html" }],
  ["GET", { accept: "text/event-stream" }],
  ["GET", upgrade],
] as const)("matches the direct boundary with %s %j", async (method, extra) => {
  const headers = {
    "x-forwarded-proto": "https",
    "x-forwarded-port": "443",
    cookie: "session=" + "x".repeat(512),
    ...extra,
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
  const direct = (size: number) => game.directRead(host, "/".padEnd(size, "a"), headers, method);
  let low = 8192;
  let high = maxHeaderSize;
  while (high - low > 1) {
    const size = Math.floor((low + high) / 2);
    if ((await direct(size)).status === 200) low = size;
    else high = size;
  }
  for (const size of [8192, 8193, low - 1, low, high, 16 * 1024]) {
    const original = await direct(size);
    const via = await site.read("/".padEnd(size, "a"), headers, method);
    expect(original.status).toBe(size <= low ? 200 : 431);
    expect(via.status).toBe(original.status);
    expect(via.body).toBe(original.body);
    expect(via.headers["content-type"]).toBe(original.headers["content-type"]);
  }
});

it.each([414, 431])(
  "preserves empty and nonempty %i replies, including refused upgrades",
  async (status) => {
    using game = await siteUpstream((req, res) => {
      const body = req.url === "/full" ? "<p>Game</p>" : "";
      res
        .writeHead(status, {
          "Content-Type": "text/html",
          "Content-Length": body.length,
          "Content-Encoding": "identity",
        })
        .end(body);
    });
    using site = await productionFixture(onlySite, undefined, game);
    for (const path of ["/empty", "/full"]) {
      for (const [method, headers] of [
        ["GET", {}],
        ["HEAD", {}],
        ["GET", upgrade],
      ] as const) {
        const original = await game.directRead(host, path, headers, method);
        const via = await site.read(path, headers, method);
        expect(via.status).toBe(original.status);
        expect(via.body).toBe(original.body);
        for (const key of ["content-type", "content-length", "content-encoding"])
          expect(via.headers[key]).toBe(original.headers[key]);
      }
    }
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

it.each(["early rejection", "upload abort", "download abort"])(
  "closes incomplete connections after %s",
  async (scenario) => {
    const started = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const sockets = new Set();
    let rejection: { status: number | undefined; body: string } | undefined;
    using site = await productionFixture(onlySite, undefined, (req, res) => {
      sockets.add(req.socket);
      if (req.url === "/next") return res.end("fresh");
      req.socket.once("close", () => closed.resolve());
      if (scenario === "early rejection")
        res.writeHead(413, { "content-type": "application/json" }).end('{"error":"too large"}');
      else if (scenario === "upload abort") req.once("data", () => started.resolve());
      else res.write("first");
    });
    if (scenario === "download abort") {
      const req = site.start("/download");
      const result = once(req, "response") as Promise<[IncomingMessage]>;
      req.end();
      const [response] = await result;
      await once(response, "data");
      response.destroy();
    } else {
      const upload = site.start(
        "/cloud-api/super-agent/uploads",
        { "content-length": String(50 * mib + 1) },
        "POST",
      );
      if (scenario === "upload abort") {
        const disconnected = once(upload, "error");
        upload.write("first");
        await started.promise;
        upload.destroy();
        await disconnected;
      } else {
        const result = once(upload, "response") as Promise<[IncomingMessage]>;
        upload.flushHeaders();
        const [response] = await result;
        rejection = { status: response.statusCode, body: await text(response) };
      }
    }
    expect(rejection).toEqual(
      scenario === "early rejection" ? { status: 413, body: '{"error":"too large"}' } : undefined,
    );
    await closed.promise;
    expect((await site.read("/next")).body).toBe("fresh");
    expect(sockets.size).toBe(2);
  },
);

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

it.each([
  ["application/json, text/event-stream;q=0", "application/json"],
  ["text/event-stream; Q=0.000", "application/json"],
  ["application/json, text/event-stream;q=0.8", "application/json"],
  ["*/*", "text/event-stream"],
  ["text/event-stream;q=0.5", "text/event-stream"],
] as const)("preserves compression negotiation for %s returning %s", async (accept, type) => {
  const payload = Buffer.from(type === "application/json" ? "{}" : "data: test\n\n");
  const explicit = accept === "text/event-stream;q=0.5";
  using site = await productionFixture(onlySite, undefined, (req, res) => {
    const encoding = req.headers["accept-encoding"];
    const compress = encoding === "gzip" && (type === "application/json" || explicit);
    res
      .writeHead(200, {
        "content-type": type,
        "x-encoding": encoding,
        ...(compress && { "content-encoding": "gzip" }),
      })
      .end(compress ? gzipSync(payload) : payload);
  });
  const response = await site.read("/negotiate", { accept, "accept-encoding": "gzip" });
  expect(response.headers["x-encoding"]).toBe(explicit ? "identity" : "gzip");
  const stream = type === "text/event-stream";
  expect(response.headers["content-encoding"]).toBe(stream ? undefined : "gzip");
  expect(response.headers["x-accel-buffering"]).toBe(stream ? "no" : undefined);
  expect(response.data).toEqual(stream ? payload : gzipSync(payload));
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
