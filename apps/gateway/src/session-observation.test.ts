import { randomBytes } from "node:crypto";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createTestSessionObserver,
  type SyntheticGate,
  type TestSessionObservation,
  type VerifiedSession,
} from "./session-observation.ts";

const epoch = () => 1 + Math.floor(Date.now() / (30 * 86_400_000));
const unknown: VerifiedSession = { state: "unknown" };

function input(token = randomBytes(32).toString("base64url")) {
  const req = new IncomingMessage(new Socket());
  req.method = "GET";
  req.url = "/motion/editor";
  req.headers = {
    host: "apps-test.powerformer.net",
    "user-agent": "Mozilla/5.0 Chrome/100.0",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    "sec-fetch-site": "none",
    accept: "text/html",
    cookie: `om_session=${token}`,
  };
  return req;
}

function grant() {
  return {
    grantHash: "c".repeat(64),
    grantKeyVersion: 1,
    generation: 1,
    visitorHash: "d".repeat(64),
    keyVersion: epoch(),
    issuedAtMs: Date.now() - 1,
    absoluteExpiresAtMs: Date.now() + 1_000,
    expiresAtMs: Date.now() + 100,
    accountLinkAllowed: true,
  };
}

function gate(): SyntheticGate {
  return { trustedSynthetic: true, grant: grant() };
}

function verified(): Extract<VerifiedSession, { state: "authenticated" }> {
  return {
    state: "authenticated",
    accountHash: "a".repeat(64),
    sessionHash: "b".repeat(64),
    keyVersion: epoch(),
    accountGeneration: 1,
    checkedAtMs: Date.now(),
    expiresAtMs: Date.now() + 1_000,
  };
}

function fixture(verify: TestSessionObservation["verify"]) {
  const lookup = vi.fn<TestSessionObservation["verify"]>(verify);
  const observer = createTestSessionObserver(lookup);
  return {
    lookup,
    inspect: (request: IncomingMessage, readGate = gate) => observer(request, Date.now(), readGate),
  };
}

beforeEach(() =>
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] }),
);
afterEach(() => vi.useRealTimers());

it("coalesces concurrent checks with a bounded fanout but does not cache positive results", async () => {
  const wait = Promise.withResolvers<VerifiedSession>();
  const { inspect, lookup } = fixture(() => wait.promise);
  const request = input();
  const work = Array.from({ length: 20 }, () => inspect(request));
  await vi.advanceTimersByTimeAsync(1);
  expect(lookup).toHaveBeenCalledTimes(1);
  const result = verified();
  wait.resolve(result);
  const results = await Promise.all(work);
  const authenticated = results.filter((value) => value?.state === "authenticated");
  expect(authenticated).toHaveLength(16);
  expect(authenticated[0]).toMatchObject({
    accountHash: result.accountHash,
    sessionHash: result.sessionHash,
    accountGeneration: result.accountGeneration,
    expiresAtMs: result.checkedAtMs + 99,
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(await inspect(request)).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("bounds work even if an adapter ignores cancellation", async () => {
  const wait = Promise.withResolvers<VerifiedSession>();
  const { inspect, lookup } = fixture(() => wait.promise);
  const work = Array.from({ length: 30 }, () => inspect(input()));
  await vi.advanceTimersByTimeAsync(75);
  expect(await Promise.all(work)).toEqual(Array.from({ length: 30 }, () => unknown));
  expect(lookup).toHaveBeenCalledTimes(4);
  for (const [, , signal] of lookup.mock.calls) expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(1_001);
  expect(await inspect(input())).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(4);
  wait.resolve(verified());
});

it("rate limits fresh checks across independent sessions", async () => {
  const { inspect, lookup } = fixture(async () => unknown);
  for (let i = 0; i < 20; i++) expect(await inspect(input())).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(8);
  await vi.advanceTimersByTimeAsync(125);
  expect(await inspect(input())).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(9);
});

it("briefly caches transport failure and opens a circuit, then retries", async () => {
  const { inspect, lookup } = fixture(async () => {
    throw new Error("synthetic outage");
  });
  const request = input();
  expect(await inspect(request)).toEqual(unknown);
  expect(await inspect(request)).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(250);
  expect(await inspect(request)).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(await inspect(input())).toEqual(unknown);
  expect(await inspect(input())).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1_001);
  const probe = Promise.withResolvers<VerifiedSession>();
  lookup.mockImplementationOnce(() => probe.promise);
  const first = inspect(request);
  expect(await inspect(input())).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(4);
  probe.resolve(unknown);
  expect(await first).toEqual(unknown);
});

it("does not accumulate widely spaced transport failures into an open circuit", async () => {
  const { inspect, lookup } = fixture(async () => {
    throw new Error("synthetic outage");
  });
  for (let i = 0; i < 3; i++) {
    expect(await inspect(input())).toEqual(unknown);
    if (i < 2) await vi.advanceTimersByTimeAsync(1_001);
  }
  expect(await inspect(input())).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(4);
});

it("rejects expired results and rechecks invalid sessions without caching them", async () => {
  const { inspect, lookup } = fixture(async () => ({ ...verified(), expiresAtMs: Date.now() }));
  const request = input();
  expect(await inspect(request)).toEqual(unknown);
  expect(await inspect(request)).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("does not reuse a result for a waiter that might have joined after the authority check", async () => {
  const wait = Promise.withResolvers<VerifiedSession>();
  const { inspect, lookup } = fixture(() => wait.promise);
  const request = input();
  const first = inspect(request);
  await vi.advanceTimersByTimeAsync(1);
  const result = verified();
  const late = inspect(request);
  wait.resolve(result);
  expect(await first).toMatchObject({ state: "authenticated" });
  expect(await late).toEqual(unknown);
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("fails closed before verification when the A gate is denied, malformed, or unavailable", async () => {
  const { inspect, lookup } = fixture(async () => verified());
  const gates: (() => SyntheticGate)[] = [
    () => ({ trustedSynthetic: false }),
    () => ({ trustedSynthetic: true, grant: null }),
    () => ({ trustedSynthetic: true, grant: { ...grant(), accountLinkAllowed: false } }),
    () => ({ trustedSynthetic: true, grant: { ...grant(), expiresAtMs: Date.now() } }),
    () => ({ trustedSynthetic: true, grant: { ...grant(), generation: 0 } }),
    () => ({ trustedSynthetic: true, grant: { ...grant(), keyVersion: epoch() + 1 } }),
    () => ({ trustedSynthetic: true, grant: { ...grant(), issuedAtMs: Date.now() + 1 } }),
    () => ({ trustedSynthetic: true, grant: { ...grant(), absoluteExpiresAtMs: Date.now() + 1 } }),
    () => ({ trustedSynthetic: true, grant: { ...grant(), visitorHash: grant().grantHash } }),
    () => {
      throw new Error("synthetic gate unavailable");
    },
  ];
  for (const readGate of gates) expect(await inspect(input(), readGate)).toEqual(unknown);
  expect(lookup).not.toHaveBeenCalled();
});

it("requires the grant to remain valid and the account generation and key epoch to match the contract", async () => {
  const pending = Promise.withResolvers<VerifiedSession>();
  const { inspect } = fixture(() => pending.promise);
  const result = inspect(input(), () => ({
    trustedSynthetic: true,
    grant: { ...grant(), expiresAtMs: Date.now() + 5 },
  }));
  await vi.advanceTimersByTimeAsync(5);
  pending.resolve(verified());
  expect(await result).toEqual(unknown);
  for (const fields of [
    { accountGeneration: 0 },
    { keyVersion: epoch() + 1 },
    { sessionHash: verified().accountHash },
    { accountHash: grant().grantHash },
  ]) {
    const { inspect: check } = fixture(async () => ({ ...verified(), ...fields }));
    expect(await check(input())).toEqual(unknown);
  }
});
