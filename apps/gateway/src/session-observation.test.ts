import { randomBytes } from "node:crypto";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestSessionObserver, type TestSessionObservation } from "./session-observation.ts";

function input(token = randomBytes(32).toString("base64url")) {
  const req = new IncomingMessage(new Socket());
  req.method = "GET";
  req.url = "/motion/editor";
  req.headers = {
    host: "apps-test.powerformer.net",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    "sec-fetch-site": "none",
    accept: "text/html",
    cookie: `om_session=${token}`,
  };
  return req;
}

function verified() {
  return {
    accountHash: "a".repeat(64),
    sessionHash: "b".repeat(64),
    keyVersion: "test-v1",
    checkedAt: Date.now(),
    expiresAt: Date.now() + 1_000,
  };
}

function fixture(verify: TestSessionObservation["verify"]) {
  const lookup = vi.fn<TestSessionObservation["verify"]>(verify);
  const record = vi.fn<TestSessionObservation["record"]>(() => true);
  const adapter = {
    authorize: () => ({ proof: "synthetic", expiresAt: Date.now() + 100 }),
    verify: lookup,
    record,
  };
  return { lookup, record, inspect: createTestSessionObserver(adapter) };
}

beforeEach(() =>
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] }),
);
afterEach(() => vi.useRealTimers());

it("coalesces concurrent checks with a bounded fanout but does not cache positive results", async () => {
  const wait = Promise.withResolvers<ReturnType<typeof verified>>();
  const { inspect, lookup, record } = fixture(() => wait.promise);
  const request = input();
  const work = Array.from({ length: 20 }, (_, i) => inspect(request, String(i)));
  await vi.advanceTimersByTimeAsync(1);
  expect(lookup).toHaveBeenCalledTimes(1);
  wait.resolve(verified());
  const results = await Promise.all(work);
  expect(results.filter((state) => state === "authenticated")).toHaveLength(16);
  expect(record).toHaveBeenCalledTimes(16);
  await vi.advanceTimersByTimeAsync(1);
  expect(await inspect(request, "next")).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("bounds work even if an adapter ignores cancellation", async () => {
  const wait = Promise.withResolvers<undefined>();
  const { inspect, lookup, record } = fixture(() => wait.promise);
  const work = Array.from({ length: 30 }, (_, i) => inspect(input(), String(i)));
  await vi.advanceTimersByTimeAsync(75);
  expect(await Promise.all(work)).toEqual(Array.from({ length: 30 }, () => "unknown"));
  expect(lookup).toHaveBeenCalledTimes(4);
  for (const [, , signal] of lookup.mock.calls) expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(1_001);
  expect(await inspect(input(), "later")).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(4);
  expect(record).not.toHaveBeenCalled();
  wait.resolve(undefined);
});

it("rate limits fresh checks across independent sessions", async () => {
  const { inspect, lookup } = fixture(async () => undefined);
  for (let i = 0; i < 20; i++) expect(await inspect(input(), String(i))).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(8);
  await vi.advanceTimersByTimeAsync(125);
  expect(await inspect(input(), "after-refill")).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(9);
});

it("briefly caches transport failure and opens a circuit, then retries", async () => {
  const { inspect, lookup } = fixture(async () => {
    throw new Error("synthetic outage");
  });
  const request = input();
  expect(await inspect(request, "a")).toBe("unknown");
  expect(await inspect(request, "b")).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(await inspect(input(), "c")).toBe("unknown");
  expect(await inspect(input(), "d")).toBe("unknown");
  expect(await inspect(input(), "e")).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1_001);
  expect(await inspect(request, "f")).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(4);
});

it("rejects expired results and rechecks invalid sessions without caching them", async () => {
  const { inspect, lookup, record } = fixture(async () => ({
    ...verified(),
    expiresAt: Date.now(),
  }));
  const request = input();
  for (const id of ["first", "second"]) expect(await inspect(request, id)).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(record).not.toHaveBeenCalled();
});

it("does not reuse a result for a waiter that might have joined after the authority check", async () => {
  const wait = Promise.withResolvers<ReturnType<typeof verified>>();
  const { inspect, lookup, record } = fixture(() => wait.promise);
  const request = input();
  const first = inspect(request, "first");
  await vi.advanceTimersByTimeAsync(1);
  const result = verified();
  const late = inspect(request, "late");
  wait.resolve(result);
  expect(await first).toBe("authenticated");
  expect(await late).toBe("unknown");
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledTimes(1);
});
