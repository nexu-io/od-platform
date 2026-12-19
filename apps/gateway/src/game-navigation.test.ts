import { once } from "node:events";
import { Agent, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { productionFixture } from "../../../scripts/lib/production-site-fixture.ts";

const forwarding = { forward: true, motion: false, game: false };
const navigation = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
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
  expect(vi.getTimerCount()).toBe(0);
  request.destroy();
  await Promise.all([closed.promise, disconnected]);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(calls).toBe(1);
  expect(console.warn).not.toHaveBeenCalled();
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
  expect(await text(response)).toBe("Gateway Timeout");
  expect(connect).toHaveBeenCalledTimes(1);
  expect(console.warn).toHaveBeenCalledTimes(1);
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"reason":"connect_timeout"'));
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"retrying":false'));
  expect(console.log).toHaveBeenCalledWith(
    expect.stringContaining('"termination_reason":"upstream_connect_error"'),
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

it.each(["GET", "HEAD", "POST"])("does not replay a %s with a body on reset", async (method) => {
  let calls = 0;
  using site = await productionFixture(forwarding, undefined, (request, response) => {
    if (request.url === "/warm") return response.end("ok");
    calls++;
    request.socket.destroy();
  });
  await site.read("/warm");
  const request = site.start("/", { ...navigation, "content-length": "1" }, method);
  const received = once(request, "response");
  request.end("x");
  const [response] = (await received) as [IncomingMessage];
  expect(response.statusCode).toBe(502);
  await text(response);
  expect(calls).toBe(1);
  expect(console.warn).not.toHaveBeenCalled();
});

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
