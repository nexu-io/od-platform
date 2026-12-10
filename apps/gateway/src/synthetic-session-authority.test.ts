import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSyntheticSessionAuthority,
  type SyntheticGate,
  type TestSessionObservation,
} from "./session-observation.ts";

type Grant = NonNullable<Extract<SyntheticGate, { trustedSynthetic: true }>["grant"]>;
type Envelope = Parameters<TestSessionObservation["verify"]>[1];
type Reader = Parameters<typeof createSyntheticSessionAuthority>[0]["readGrant"];
const origin = "https://apps-test.powerformer.net";
const epochMs = 30 * 86_400_000;
const epoch = () => 1 + Math.floor(Date.now() / epochMs);
const trusted: SyntheticGate = { trustedSynthetic: true, grant: null };
const untrusted: SyntheticGate = { trustedSynthetic: false };
const unknown = { state: "unknown" };

function setup() {
  const grants = new Map<string, Grant>();
  const readGrant = vi.fn<Reader>(async (key, version) => {
    const current = grants.get(key);
    return current?.grantKeyVersion === version ? current : null;
  });
  const authority = createSyntheticSessionAuthority({
    deployment: "test",
    origin,
    enabled: true,
    readGrant,
  });
  if (!authority) throw new Error("Synthetic fixture disabled");
  function grant(overrides: Partial<Grant> = {}) {
    const current: Grant = {
      grantHash: randomBytes(32).toString("hex"),
      grantKeyVersion: epoch(),
      generation: 1,
      visitorHash: randomBytes(32).toString("hex"),
      keyVersion: epoch(),
      issuedAtMs: Date.now() - 1,
      absoluteExpiresAtMs: Date.now() + 60 * 60_000,
      expiresAtMs: Date.now() + 60 * 60_000,
      accountLinkAllowed: true,
      ...overrides,
    };
    grants.set(current.grantHash, current);
    return current;
  }
  const gate = (value: Grant): SyntheticGate => ({ trustedSynthetic: true, grant: value });
  async function issue(account: string, value?: Grant) {
    const session = authority?.issue(account, trusted);
    if (!session) throw new Error("Synthetic login not issued");
    if (
      value &&
      !(await authority?.bind(session.token, gate(value), true, new AbortController().signal))
    )
      throw new Error("Synthetic grant not bound");
    return session.token;
  }
  const verify = (token: string, value: Envelope, signal = new AbortController().signal) =>
    authority.verify(token, value, signal);
  return { authority, readGrant, grants, grant, gate, issue, verify };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

it("is unavailable in production, local, and unconfigured Test", () => {
  const readGrant = vi.fn<Reader>(async () => null);
  for (const deployment of ["production", "prod", "local", "preview"])
    expect(
      createSyntheticSessionAuthority({ deployment, origin, enabled: true, readGrant }),
    ).toBeUndefined();
  expect(
    createSyntheticSessionAuthority({ deployment: "test", origin, readGrant }),
  ).toBeUndefined();
  expect(
    createSyntheticSessionAuthority({ deployment: "test", origin, enabled: false, readGrant }),
  ).toBeUndefined();
  expect(
    createSyntheticSessionAuthority({
      deployment: "test",
      origin: "https://other.example",
      enabled: true,
      readGrant,
    }),
  ).toBeUndefined();
  expect(readGrant).not.toHaveBeenCalled();
});

it("accepts only its own marked synthetic tokens and binds an authorized grant before lookup", async () => {
  const { authority, issue, grant, gate, verify, readGrant } = setup();
  const value = grant();
  expect(authority.issue("synthetic-a", untrusted)).toBeUndefined();
  expect(authority.issue("arbitrary-account", trusted)).toBeUndefined();
  const token = await issue("synthetic-a");
  expect(token.length).toBe(43);
  expect(Buffer.from(token, "base64url").subarray(0, 8).toString()).toBe("ODDRILL1");
  expect(await verify(token, value)).toEqual(unknown);
  const random = randomBytes(32).toString("base64url");
  expect(await verify(random, value)).toEqual(unknown);
  expect(await authority.bind(token, untrusted, true, new AbortController().signal)).toBe(false);
  expect(readGrant).not.toHaveBeenCalled();
  expect(await authority.bind(token, gate(value), true, new AbortController().signal)).toBe(true);
  expect(await verify(token, value)).toMatchObject({
    state: "authenticated",
    accountGeneration: 1,
    keyVersion: epoch(),
  });
  expect(readGrant).toHaveBeenCalledTimes(2);
  expect(readGrant).toHaveBeenCalledWith(
    value.grantHash,
    value.grantKeyVersion,
    expect.any(AbortSignal),
  );
  authority.close();
  expect(await verify(token, value)).toEqual(unknown);
  expect(authority.issue("synthetic-a", trusted)).toBeUndefined();
});

it("deduplicates the same account across two distinct sessions only in the same epoch", async () => {
  const { issue, grant, verify, authority } = setup();
  const first = grant();
  const second = grant();
  const a = await issue("synthetic-a", first);
  const b = await issue("synthetic-a", second);
  const c = await issue("synthetic-b", second);
  const [one, two, other] = await Promise.all([
    verify(a, first),
    verify(b, second),
    verify(c, second),
  ]);
  if (
    one.state !== "authenticated" ||
    two.state !== "authenticated" ||
    other.state !== "authenticated"
  )
    throw new Error("Fixture unexpectedly unverified");
  expect(one.accountHash).toMatch(/^[a-f0-9]{64}$/u);
  expect(one.accountHash).toBe(two.accountHash);
  expect(one.sessionHash).not.toBe(two.sessionHash);
  expect(one.accountHash).not.toBe(one.sessionHash);
  expect(one.accountHash).not.toBe(other.accountHash);
  expect(await verify(a, second)).toEqual(unknown);
  expect(authority.revokeSession(a, trusted)).toBe(true);
  expect(await verify(a, first)).toEqual(unknown);
  expect(await verify(b, second)).toMatchObject({ state: "authenticated" });
});

it("withdraws globally, gives C idempotent tombstones, and never revives stale device grants", async () => {
  const { authority, issue, grant, gate, verify } = setup();
  const first = grant(),
    second = grant();
  const a = await issue("synthetic-a", first),
    b = await issue("synthetic-a", second);
  const initial = await verify(a, first);
  if (initial.state !== "authenticated") throw new Error("Fixture unexpectedly unverified");
  const targets = authority.revokeAccount(a, trusted);
  expect(targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        purpose: "account",
        hash: initial.accountHash,
        keyVersion: epoch(),
        generation: 2,
      }),
    ]),
  );
  expect(authority.revokeAccount(b, trusted)).toEqual(targets);
  expect(await verify(a, first)).toEqual(unknown);
  expect(await verify(b, second)).toEqual(unknown);
  await vi.advanceTimersByTimeAsync(2);
  const fresh = grant();
  expect(await authority.bind(a, gate(fresh), true, new AbortController().signal)).toBe(false);
  expect(authority.confirmAccountRevocation(a, 1, trusted)).toBe(false);
  expect(authority.confirmAccountRevocation(a, 2, trusted)).toBe(true);
  expect(await authority.bind(a, gate(first), true, new AbortController().signal)).toBe(false);
  expect(await authority.bind(a, gate(fresh), false, new AbortController().signal)).toBe(false);
  expect(await authority.bind(a, gate(fresh), true, new AbortController().signal)).toBe(true);
  expect(await verify(a, fresh)).toMatchObject({
    state: "authenticated",
    accountGeneration: 3,
    accountHash: initial.accountHash,
  });
  expect(await verify(b, second)).toEqual(unknown);
  expect(await authority.bind(b, gate(second), true, new AbortController().signal)).toBe(false);
});

it("checks current grant generation, expiry, and revocation across an asynchronous read", async () => {
  const { authority, issue, grant, verify, grants, readGrant } = setup();
  const value = grant();
  const token = await issue("synthetic-a", value);
  grants.set(value.grantHash, { ...value, generation: 2 });
  expect(await verify(token, value)).toEqual(unknown);
  grants.set(value.grantHash, { ...value, expiresAtMs: Date.now() });
  expect(await verify(token, value)).toEqual(unknown);
  grants.set(value.grantHash, value);
  const pending = Promise.withResolvers<Grant | null>();
  readGrant.mockImplementationOnce(() => pending.promise);
  const result = verify(token, value);
  authority.revokeAccount(token, trusted);
  pending.resolve(value);
  expect(await result).toEqual(unknown);
});

it("rejects unavailable and aborted lookups without refreshing the fixture session", async () => {
  const { authority, issue, grant, verify, readGrant } = setup();
  const value = grant();
  const token = await issue("synthetic-a", value);
  readGrant.mockClear();
  expect(authority.setAvailable(false, untrusted)).toBe(false);
  expect(authority.setAvailable(false, trusted)).toBe(true);
  await expect(verify(token, value)).rejects.toThrow("Synthetic authority unavailable");
  expect(readGrant).not.toHaveBeenCalled();
  authority.setAvailable(true, trusted);
  const abort = new AbortController();
  const pending = Promise.withResolvers<Grant | null>();
  readGrant.mockImplementationOnce(() => pending.promise);
  const result = verify(token, value, abort.signal);
  abort.abort();
  pending.resolve(value);
  expect(await result).toEqual(unknown);
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(await verify(token, value)).toEqual(unknown);
});

it("rotates analysis hashes across an event epoch without bridging them", async () => {
  vi.setSystemTime(epoch() * epochMs - 10);
  const { issue, grant, grants, verify } = setup();
  const value = grant();
  const token = await issue("synthetic-a", value);
  const prior = await verify(token, value);
  await vi.advanceTimersByTimeAsync(20);
  const next = { ...value, keyVersion: epoch() };
  grants.set(value.grantHash, next);
  const current = await verify(token, next);
  if (prior.state !== "authenticated" || current.state !== "authenticated")
    throw new Error("Fixture unexpectedly unverified");
  expect(current.keyVersion).toBe(prior.keyVersion + 1);
  expect(current.accountHash).not.toBe(prior.accountHash);
  expect(current.sessionHash).not.toBe(prior.sessionHash);
});

it("bounds unbound synthetic sessions and releases capacity at expiry", async () => {
  const { authority } = setup();
  for (let i = 0; i < 128; i++) expect(authority.issue("synthetic-a", trusted)).toBeDefined();
  expect(authority.issue("synthetic-a", trusted)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(authority.issue("synthetic-b", trusted)).toBeDefined();
  authority.close();
});

it("cannot bind a stale grant or re-enable an account during a concurrent withdrawal", async () => {
  const { authority, issue, grant, gate, grants, readGrant, verify } = setup();
  const value = grant();
  const token = await issue("synthetic-a");
  grants.delete(value.grantHash);
  expect(await authority.bind(token, gate(value), true, new AbortController().signal)).toBe(false);
  grants.set(value.grantHash, value);
  const pending = Promise.withResolvers<Grant | null>();
  readGrant.mockImplementationOnce(() => pending.promise);
  const bound = authority.bind(token, gate(value), true, new AbortController().signal);
  authority.revokeAccount(token, trusted);
  pending.resolve(value);
  expect(await bound).toBe(false);
  expect(await verify(token, value)).toEqual(unknown);
});
