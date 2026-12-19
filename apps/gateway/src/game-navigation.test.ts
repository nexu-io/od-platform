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

it("replaces a stalled document connection after two seconds", async () => {
  using site = await productionFixture(forwarding);
  const request = site.start("/", navigation);
  const received = once(request, "response");
  const connecting = Promise.withResolvers<void>();
  vi.spyOn(Agent.prototype, "createConnection").mockImplementationOnce(() => {
    connecting.resolve();
    return undefined;
  });
  request.end();
  await connecting.promise;
  vi.advanceTimersByTime(2_000);
  const [response] = (await received) as [IncomingMessage];
  expect(await text(response)).toBe("/");
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"reason":"connect_timeout"'));
  expect(console.warn).toHaveBeenCalledWith(
    expect.stringContaining('"termination_reason":"upstream_connect_error"'),
  );
});

it("clears the reused socket's header deadline on client disconnect without retrying", async () => {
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
  // Let the outbound close event run without advancing the fake clock past the deadline.
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0), { interval: 0 });
  vi.advanceTimersByTime(60_000);
  expect(calls).toBe(1);
  expect(console.warn).not.toHaveBeenCalled();
});

it.each(["GET", "HEAD"])(
  "recovers a silent reused %s socket even when the fresh response takes seven seconds",
  async (method) => {
    const pending = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<ServerResponse>();
    const sockets = new Set();
    const paths: string[] = [];
    using site = await productionFixture(forwarding, undefined, (request, response) => {
      sockets.add(request.socket);
      if (request.url === "/warm") return response.end("ok");
      paths.push(request.method + " " + request.url);
      if (paths.length === 1) pending.resolve();
      else retry.resolve(response);
    });
    await site.read("/warm");
    const result = site.read("/?page=PRIVATE_VALUE", navigation, method);
    await pending.promise;
    expect(sockets.size).toBe(1);
    vi.advanceTimersByTime(5_000);
    const fresh = await retry.promise;
    vi.advanceTimersByTime(7_000);
    fresh.end("fresh");
    await expect(result).resolves.toMatchObject({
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

it("ends two stalled connection attempts with one 504 and logs the final timeout", async () => {
  using site = await productionFixture(forwarding);
  const request = site.start("/", navigation);
  const received = once(request, "response");
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const connect = vi
    .spyOn(Agent.prototype, "createConnection")
    .mockImplementationOnce(() => {
      first.resolve();
      return undefined;
    })
    .mockImplementationOnce(() => {
      second.resolve();
      return undefined;
    });
  request.end();
  await first.promise;
  vi.advanceTimersByTime(2_000);
  await second.promise;
  vi.advanceTimersByTime(2_000);
  const [response] = (await received) as [IncomingMessage];
  expect(response.statusCode).toBe(504);
  expect(await text(response)).toBe("Gateway Timeout");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(console.warn).toHaveBeenCalledTimes(2);
  expect(console.warn).toHaveBeenLastCalledWith(expect.stringContaining('"retrying":false'));
  expect(console.log).toHaveBeenCalledTimes(1);
  expect(console.log).toHaveBeenCalledWith(
    expect.stringContaining('"termination_reason":"upstream_connect_error"'),
  );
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

it("cancels the header deadline before streaming a long document", async () => {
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
