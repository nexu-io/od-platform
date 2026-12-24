import { completionLog } from "./request-observation.ts";
import { once } from "node:events";
import { Agent, type IncomingMessage, type ServerResponse } from "node:http";
import { createConnection, type Socket } from "node:net";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { productionFixture } from "../../../scripts/lib/production-site-fixture.ts";

vi.mock(import("./env.ts"), async (original) => ({
  ...(await original()),
  observationEnv: "prod" as const,
}));

const forwarding = { forward: true, motion: false, game: false };
const navigation = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(completionLog, "write").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("closes a reused upstream on client disconnect before headers without timers or retries", async () => {
  const started = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const sockets = new Set();
  let calls = 0;
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    sockets.add(request.socket);
    if (request.url === "/warm") return response.end("ok");
    calls++;
    response.once("close", closed.resolve);
    started.resolve();
  });
  await site.read("/warm");
  expect(vi.getTimerCount()).toBe(0);
  const request = site.start("/", navigation);
  const disconnected = once(request, "error");
  request.end();
  await started.promise;
  expect(sockets.size).toBe(1);
  vi.advanceTimersByTime(4_999);
  expect(vi.getTimerCount()).toBe(1);
  request.destroy();
  await Promise.all([closed.promise, disconnected]);
  // Wait for the gateway's close event without advancing the clock past the threshold.
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0), { interval: 0 });
  vi.advanceTimersByTime(60_000);
  expect(site.metrics.render()).not.toContain("od_game_document_");
  expect(calls).toBe(1);
  expect(console.warn).not.toHaveBeenCalled();
});

async function stalledDocument() {
  const started = Promise.withResolvers<Socket>();
  const closed = Promise.withResolvers<void>();
  let warm: Socket | undefined;
  let attempts = 0;
  const site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") {
      warm = request.socket;
      return response.end("ok");
    }
    attempts++;
    if (request.socket !== warm) return response.end("healthy");
    response.once("close", closed.resolve);
    started.resolve(request.socket);
  });
  await site.read("/warm");
  const request = site.start("/", navigation);
  const received = once(request, "response");
  request.end();
  const reused = await started.promise;
  return { ...site, request, received, reused, closed: closed.promise, attempts: () => attempts };
}

it("keeps a silent reused socket until cancellation even if a fresh one would work", async () => {
  using site = await stalledDocument();
  vi.advanceTimersByTime(4_999);
  expect(site.metrics.render()).not.toContain("od_game_document_");
  vi.advanceTimersByTime(60_000);
  expect(site.metrics.render()).toContain(
    'od_game_document_slow_headers_total{service="od-gateway",upstream_socket="reused"} 1',
  );
  expect(site.reused.destroyed).toBe(false);
  site.request.destroy();
  await expect(site.received).rejects.toMatchObject({ code: "ECONNRESET" });
  await site.closed;
  expect(site.attempts()).toBe(1);
  expect(site.metrics.render()).not.toContain("od_game_document_retry_delay_seconds");
  expect(console.warn).not.toHaveBeenCalled();
});

it("records a slow wait and retries only when the reused socket resets after 5.8 seconds", async () => {
  using site = await stalledDocument();
  vi.advanceTimersByTime(5_800);
  expect(site.metrics.render()).toContain(
    'od_game_document_slow_headers_total{service="od-gateway",upstream_socket="reused"} 1',
  );
  expect(site.metrics.render()).not.toContain("od_game_document_retry_delay_seconds");
  expect(console.warn).not.toHaveBeenCalled();
  site.reused.destroy();
  const [response] = (await site.received) as [IncomingMessage];
  expect(response.statusCode).toBe(200);
  expect(await text(response)).toBe("healthy");
  expect(site.attempts()).toBe(2);
  expect(response.headers["x-od-request-id"]).toBeTruthy();
  expect(JSON.parse(String(vi.mocked(completionLog.write).mock.calls.at(-1)?.[0]))).toMatchObject({
    request_id: response.headers["x-od-request-id"],
    status: 200,
    upstream_status: 200,
    upstream_retried: true,
    upstream_duration_ms: 5_800,
  });
  const histogram = site.metrics.render();
  expect(histogram).toContain(
    'od_game_document_retry_delay_seconds_bucket{service="od-gateway",le="5"} 0',
  );
  expect(histogram).toContain(
    'od_game_document_retry_delay_seconds_bucket{service="od-gateway",le="30"} 1',
  );
  expect(histogram).toContain('od_game_document_retry_delay_seconds_count{service="od-gateway"} 1');
});

function delayLookup(ms: number) {
  const pending = Promise.withResolvers<Socket>();
  vi.spyOn(Agent.prototype, "createConnection").mockImplementationOnce(({ port, timeout }) => {
    const socket = createConnection({
      host: "game.test",
      port: Number(port),
      family: 4,
      timeout,
      lookup: (_host, _options, done) => {
        setTimeout(() => done(null, "127.0.0.1", 4), ms);
      },
    });
    pending.resolve(socket);
    return socket;
  });
  return pending.promise;
}

it.each([
  [3_500, 200],
  [11_000, 502],
])(
  "gives ordinary pooled requests ten seconds to connect with a %i ms lookup",
  async (delay, status) => {
    using site = await productionFixture(forwarding);
    const request = site.start("/api/slow");
    const received = once(request, "response");
    const pending = delayLookup(delay);
    request.end();
    const socket = await pending;
    expect(socket.timeout).toBe(10_000);
    await vi.advanceTimersByTimeAsync(Math.min(delay, 10_000));
    const [response] = (await received) as [IncomingMessage];
    expect(response.statusCode).toBe(status);
    expect(await text(response)).toBe(status === 200 ? "/api/slow" : "Bad Gateway");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(completionLog.write).toHaveBeenCalledTimes(1);
  },
);

it("cancels a pending lookup before the connect and idle timers fire", async () => {
  using site = await productionFixture(forwarding);
  const request = site.start("/", navigation);
  const disconnected = once(request, "error");
  const pending = delayLookup(3_500);
  request.end();
  const socket = await pending;
  const closed = once(socket, "close");
  vi.advanceTimersByTime(1_999);
  request.destroy();
  await Promise.all([disconnected, closed]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(vi.getTimerCount()).toBe(0);
  expect(console.warn).not.toHaveBeenCalled();
  expect(completionLog.write).toHaveBeenCalledTimes(1);
});

it.each(["GET", "HEAD"])(
  "waits for slow response headers on the original reused %s socket",
  async (method) => {
    const started = Promise.withResolvers<ServerResponse>();
    const sockets = new Set();
    let calls = 0;
    using site = await productionFixture(forwarding, undefined, (request, response) => {
      sockets.add(request.socket);
      if (request.url === "/warm") return response.end("ok");
      calls++;
      started.resolve(response);
    });
    await site.read("/warm");
    const result = site.read("/", navigation, method);
    const upstream = await started.promise;
    vi.advanceTimersByTime(30_000);
    expect(upstream.destroyed).toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
    upstream.end("slow");
    await expect(result).resolves.toMatchObject({
      status: 200,
      body: method === "HEAD" ? "" : "slow",
    });
    expect(sockets.size).toBe(1);
    expect(calls).toBe(1);
  },
);

it("allows seven seconds for the first document response on a fresh socket without retrying", async () => {
  const started = Promise.withResolvers<ServerResponse>();
  let calls = 0;
  using site = await productionFixture(forwarding, undefined, (_request, response) => {
    calls++;
    started.resolve(response);
  });
  const result = site.read("/", navigation);
  const upstream = await started.promise;
  vi.advanceTimersByTime(7_000);
  expect(site.metrics.render()).toContain(
    'od_game_document_slow_headers_total{service="od-gateway",upstream_socket="new"} 1',
  );
  upstream.end("slow page");
  await expect(result).resolves.toMatchObject({ status: 200, body: "slow page" });
  expect(calls).toBe(1);
  expect(console.warn).not.toHaveBeenCalled();
});

it("does not replay a stalled fresh connection after the two-second connect timeout", async () => {
  using site = await productionFixture(forwarding);
  const request = site.start("/", navigation);
  const received = once(request, "response");
  const connecting = Promise.withResolvers<void>();
  const connect = vi.spyOn(Agent.prototype, "createConnection").mockImplementationOnce(() => {
    connecting.resolve();
    return undefined;
  });
  request.end();
  await connecting.promise;
  vi.advanceTimersByTime(2_000);
  const [response] = (await received) as [IncomingMessage];
  expect(response.statusCode).toBe(504);
  const id = response.headers["x-od-request-id"];
  expect(id).toBeTruthy();
  expect(JSON.parse(String(vi.mocked(completionLog.write).mock.calls[0]?.[0]))).toMatchObject({
    request_id: id,
    status: 504,
    upstream_status: null,
    upstream_retried: false,
    upstream_duration_ms: expect.any(Number),
  });
  expect(await text(response)).toBe("Gateway Timeout");
  expect(connect).toHaveBeenCalledTimes(1);
  expect(console.warn).toHaveBeenCalledTimes(1);
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"reason":"connect_timeout"'));
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"retrying":false'));
  expect(completionLog.write).toHaveBeenCalledTimes(1);
  expect(completionLog.write).toHaveBeenCalledWith(
    expect.stringContaining('"termination_reason":"upstream_connect_error"'),
    true,
  );
});

it.each(["GET", "HEAD"])(
  "retries a reused %s hang-up immediately on a fresh socket",
  async (method) => {
    const sockets = new Set();
    const paths: string[] = [];
    using site = await productionFixture(forwarding, undefined, (request, response) => {
      sockets.add(request.socket);
      if (request.url === "/warm") return response.end("ok");
      paths.push(request.method + " " + request.url);
      if (sockets.size === 1) request.socket.destroy();
      else response.end("fresh");
    });
    await site.read("/warm");
    await expect(site.read("/?page=PRIVATE_VALUE", navigation, method)).resolves.toMatchObject({
      status: 200,
      body: method === "HEAD" ? "" : "fresh",
    });
    expect(sockets.size).toBe(2);
    expect(paths).toEqual(Array(2).fill(method + " /?page=PRIVATE_VALUE"));
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('"upstream_socket":"reused"'),
    );
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("PRIVATE_VALUE"));
  },
);

it.each(["EPIPE", "ERR_SOCKET_CLOSED"])(
  "retries %s on a reused socket before headers",
  async (code) => {
    const started = Promise.withResolvers<void>();
    let calls = 0;
    using site = await productionFixture(forwarding, undefined, (request, response) => {
      if (request.url === "/warm") return response.end("ok");
      if (++calls === 1) started.resolve();
      else response.end("fresh");
    });
    await site.read("/warm");
    const request = site.start("/", navigation);
    const received = once(request, "response");
    const reuse = vi.spyOn(Agent.prototype, "reuseSocket");
    request.end();
    await started.promise;
    const outbound = reuse.mock.calls.find(([, attempt]) => attempt !== request)?.[1];
    if (!outbound) throw new Error("expected a reused upstream socket");
    outbound.destroy(Object.assign(new Error(code), { code }));
    const [response] = (await received) as [IncomingMessage];
    expect(await text(response)).toBe("fresh");
    expect(calls).toBe(2);
  },
);

it.each([true, false])("never retries a reset on a fresh socket (warm pool: %s)", async (warm) => {
  let calls = 0;
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") return response.end("ok");
    calls++;
    request.socket.destroy();
  });
  if (warm) await site.read("/warm");
  await expect(site.read("/", navigation)).resolves.toMatchObject({ status: 502 });
  expect(calls).toBe(warm ? 2 : 1);
});

it.each([
  ["GET", "/file?download=1", {}, ""],
  ["GET", "/file?raw=1", {}, ""],
  ["GET", "/exports/job", {}, ""],
  ["GET", "/files/package.zip", {}, ""],
  ["GET", "/cloud-api/super-agent/chats/test/export", {}, ""],
  ["GET", "/api/game/games/g1", {}, ""],
  ["GET", "/", { range: "bytes=0-99" }, ""],
  ["GET", "/", { accept: "text/html, text/event-stream" }, ""],
  ["GET", "/", { accept: "text/event-stream" }, ""],
  ["GET", "/", { accept: "*/*" }, ""],
  ["HEAD", "/", { accept: "text/*" }, ""],
  ["GET", "/", { "transfer-encoding": "chunked" }, "chunk"],
  ["GET", "/", { "content-length": "1" }, "x"],
  ["HEAD", "/", { "content-length": "1" }, "x"],
  ["POST", "/", { "content-length": "1" }, "x"],
] as const)(
  "does not replay %s %s %o on a reused socket reset",
  async (method, path, headers, body) => {
    let warm: Socket | undefined;
    const target = Promise.withResolvers<IncomingMessage>();
    let calls = 0;
    using site = await productionFixture(forwarding, undefined, (request, response) => {
      if (request.url === "/warm") {
        warm = request.socket;
        return response.end("ok");
      }
      if (++calls === 1) target.resolve(request);
      else response.end("unexpected retry");
    });
    await site.read("/warm");
    const request = site.start(path, { ...navigation, ...headers }, method);
    const received = once(request, "response");
    request.end(body);
    const upstream = await target.promise;
    expect(upstream.socket).toBe(warm);
    expect(upstream.url).toBe(path);
    expect(upstream.headers).toMatchObject(headers);
    expect(await text(upstream)).toBe(body);
    upstream.socket.resetAndDestroy();
    const [response] = (await received) as [IncomingMessage];
    expect(response.statusCode).toBe(502);
    await text(response);
    expect(calls).toBe(1);
    expect(site.metrics.render()).not.toContain("od_game_document_retry_delay_seconds");
    expect(console.warn).not.toHaveBeenCalled();
  },
);

it("never retries after forwarding response headers on a reused socket", async () => {
  const started = Promise.withResolvers<ServerResponse>();
  let calls = 0;
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") return response.end("ok");
    calls++;
    response.write("partial");
    started.resolve(response);
  });
  await site.read("/warm");
  const request = site.start("/", navigation);
  const received = once(request, "response");
  request.end();
  const [response] = (await received) as [IncomingMessage];
  const body = text(response);
  (await started.promise).destroy();
  await expect(body).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(calls).toBe(1);
  expect(console.warn).not.toHaveBeenCalled();
});

it("recovers a reset on a reused socket without replaying an HTTP error response", async () => {
  let calls = 0;
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") return response.end("ok");
    if (++calls === 1) request.socket.destroy();
    else response.writeHead(503).end("unavailable");
  });
  await site.read("/warm");
  await expect(site.read("/", navigation)).resolves.toMatchObject({
    status: 503,
    body: "unavailable",
  });
  expect(calls).toBe(2);
  expect(completionLog.write).toHaveBeenLastCalledWith(
    expect.stringContaining('"upstream_retried":true'),
    true,
  );
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"reason":"reset"'));
});

it("streams a long document on a reused socket", async () => {
  const pending = Promise.withResolvers<ServerResponse>();
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") return response.end("ok");
    response.write("first");
    pending.resolve(response);
  });
  await site.read("/warm");
  const request = site.start("/", navigation);
  const received = once(request, "response");
  request.end();
  const [response] = (await received) as [IncomingMessage];
  const body = text(response);
  vi.advanceTimersByTime(60_000);
  (await pending.promise).end("last");
  await expect(body).resolves.toBe("firstlast");
  expect(console.warn).not.toHaveBeenCalled();
});

it.each([
  ["GET", { ...navigation, accept: "text/html, text/event-stream" }],
  ["GET", { ...navigation, accept: "application/zip" }],
  ["GET", { ...navigation, range: "bytes=0-99" }],
  ["GET", { ...navigation, "sec-fetch-dest": "iframe" }],
  ["GET", { ...navigation, "sec-fetch-mode": "cors" }],
  ["POST", navigation],
  ["GET", { ...navigation, "content-length": "1" }],
  ["GET", { ...navigation, connection: "Upgrade", upgrade: "websocket" }],
] as const)("leaves %s %o outside navigation deadlines", async (method, headers) => {
  const pending = Promise.withResolvers<ServerResponse>();
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") return response.end("ok");
    pending.resolve(response);
  });
  await site.read("/warm");
  const request = site.start("/", headers, method);
  const received = once(request, "response");
  request.end("content-length" in headers ? "x" : undefined);
  const upstream = await pending.promise;
  vi.advanceTimersByTime(60_000);
  upstream.end("still open");
  const [response] = (await received) as [IncomingMessage];
  expect(await text(response)).toBe("still open");
  expect(console.warn).not.toHaveBeenCalled();
});

it.each([
  "/cloud-api/super-agent/chats/test/export",
  "/api/game/games/g1/export?format=zip",
  "/motion-api/exports/j/view",
  "/api/game/super-agent/uploads/u1",
  "/files/package.zip",
  "/exports/job/download",
  "/file?download=1",
  "/file?raw=1",
])("does not replay a slow Firefox download marked as a document at %s", async (path) => {
  const started = Promise.withResolvers<void>();
  let calls = 0;
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") return response.end("ok");
    calls++;
    setTimeout(() => {
      response
        .writeHead(200, { "content-disposition": 'attachment; filename="game.zip"' })
        .end("zip");
    }, 6_100);
    started.resolve();
  });
  await site.read("/warm");
  const result = site.read(path, {
    ...navigation,
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  });
  await started.promise;
  await vi.advanceTimersByTimeAsync(6_100);
  await expect(result).resolves.toMatchObject({ status: 200, body: "zip" });
  expect(calls).toBe(1);
  expect(console.warn).not.toHaveBeenCalled();
});
