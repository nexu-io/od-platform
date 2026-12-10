import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSyntheticSessionAuthority,
  createSyntheticSessionController,
  SYNTHETIC_SESSION_CONTROL_PATH,
  stripSyntheticSession,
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

const controlPath = SYNTHETIC_SESSION_CONTROL_PATH;
type Revoke = Parameters<typeof createSyntheticSessionController>[0]["revoke"];

function controllerSetup() {
  const fixture = setup();
  fixture.authority.close();
  const revoke = vi.fn<Revoke>(async () => "revoked");
  const controller = createSyntheticSessionController({
    deployment: "test",
    origin,
    enabled: true,
    readGrant: fixture.readGrant,
    revoke,
  });
  if (!controller) throw new Error("Synthetic controller disabled");
  const signal = new AbortController().signal;
  function command(
    action: string,
    headers: Record<string, string> = {},
    gate: SyntheticGate = trusted,
    path = controlPath,
    method = "POST",
  ) {
    return controller?.handle(
      new Request(origin + path, {
        method,
        headers: {
          origin,
          "sec-fetch-site": "same-origin",
          "x-od-drill-action": action,
          ...headers,
        },
      }),
      gate,
      signal,
    );
  }
  async function login(account: string, value?: Grant) {
    const response = await command("issue", { "x-od-drill-account": account });
    const cookie = response?.headers.get("set-cookie")?.split(";", 1)[0];
    if (!cookie || response?.status !== 204) throw new Error("Synthetic issue failed");
    const token = cookie.slice("om_session=".length);
    if (value) {
      const result = await command(
        "bind",
        { cookie, "x-od-drill-consent": "explicit" },
        fixture.gate(value),
      );
      if (result?.status !== 204) throw new Error("Synthetic bind failed");
    }
    return { token, cookie };
  }
  return { ...fixture, controller, revoke, command, login, signal };
}

it("guards the synthetic control route before setting or clearing cookies", async () => {
  const { command, readGrant, revoke } = controllerSetup();
  expect(
    createSyntheticSessionController({
      deployment: "prod",
      origin,
      enabled: true,
      readGrant,
      revoke,
    }),
  ).toBeUndefined();
  expect(
    createSyntheticSessionController({ deployment: "test", origin, readGrant, revoke }),
  ).toBeUndefined();
  const headers = { "x-od-drill-account": "synthetic-a" };
  const denied = [
    await command("issue", headers, untrusted),
    await command("issue", { ...headers, origin: "https://other.example" }),
    await command("issue", { ...headers, "sec-fetch-site": "cross-site" }),
    await command("issue", headers, trusted, controlPath + "?unexpected=1"),
    await command("issue", headers, trusted, controlPath, "GET"),
  ];
  for (const response of denied) {
    expect(response?.status).toBe(404);
    expect(response?.headers.get("set-cookie")).toBeNull();
    expect(response?.headers.get("cache-control")).toBe("private, no-store");
  }
  const realFormat = Buffer.alloc(32, 1).toString("base64url");
  const other = await command("issue", { ...headers, cookie: `om_session=${realFormat}` });
  expect(other?.status).toBe(400);
  expect(other?.headers.get("set-cookie")).toBeNull();
  expect((await command("issue", { "x-od-drill-account": "other" }))?.status).toBe(400);
  expect(readGrant).not.toHaveBeenCalled();
  const oversized = await command("issue", { ...headers, cookie: "x".repeat(8193) });
  expect(oversized?.status).toBe(400);
  expect(oversized?.headers.get("set-cookie")).toBeNull();
  const issued = await command("issue", headers);
  expect(issued?.status).toBe(204);
  expect(issued?.headers.get("set-cookie")).toMatch(
    /^om_session=[A-Za-z0-9_-]{43}; Max-Age=1800; Path=\/; Secure; HttpOnly; SameSite=Lax$/u,
  );
});

it("uses the fixed controller to bind, revoke, and reissue only fixture sessions", async () => {
  const { controller, login, grant, gate, command, signal } = controllerSetup();
  const value = grant();
  const { token, cookie } = await login("synthetic-a", value);
  expect(await controller.verify(token, value, signal)).toMatchObject({ state: "authenticated" });
  const prematureSwitch = await command(
    "issue",
    { cookie, "x-od-drill-account": "synthetic-b" },
    gate(value),
  );
  expect(prematureSwitch?.status).toBe(409);
  const logout = await command("revoke", { cookie, "x-od-drill-revoke": "session" });
  expect(logout?.status).toBe(204);
  expect(logout?.headers.get("set-cookie")).toContain("om_session=; Max-Age=0");
  expect(await controller.verify(token, value, signal)).toEqual(unknown);
  const next = await login("synthetic-b");
  expect(next.token).not.toBe(token);
  expect(await controller.verify(next.token, value, signal)).toEqual(unknown);
});

it("does not acknowledge account withdrawal until C confirms every tombstone", async () => {
  vi.setSystemTime((epoch() - 1) * epochMs + 10);
  const { controller, login, grant, gate, command, signal, revoke } = controllerSetup();
  const value = grant();
  const { token, cookie } = await login("synthetic-a", value);
  revoke.mockResolvedValueOnce("revoked").mockResolvedValueOnce("unavailable");
  const withdraw = () => command("revoke", { cookie, "x-od-drill-revoke": "account" });
  expect((await withdraw())?.status).toBe(503);
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(await controller.verify(token, value, signal)).toEqual(unknown);
  await vi.advanceTimersByTimeAsync(2);
  const fresh = grant();
  const bind = () => command("bind", { cookie, "x-od-drill-consent": "explicit" }, gate(fresh));
  expect((await bind())?.status).toBe(409);
  const completed = await withdraw();
  expect(completed?.status).toBe(204);
  expect(completed?.headers.get("set-cookie")).toBeNull();
  expect((await bind())?.status).toBe(204);
  expect(await controller.verify(token, fresh, signal)).toMatchObject({
    state: "authenticated",
    accountGeneration: 3,
  });
});

it("forces only gated known-route 404 and strips fixture cookies and drill headers before proxy", async () => {
  const { controller, login, signal } = controllerSetup();
  const { cookie, token } = await login("synthetic-a");
  const headers = {
    "user-agent": "Mozilla/5.0 Chrome/100.0",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    "sec-fetch-site": "same-origin",
    accept: "text/html",
    "x-od-drill-fault": "404",
    "x-od-drill-action": "unexpected",
    cookie: `${cookie}; unrelated=keep`,
  };
  const fault = await controller.handle(
    new Request(origin + "/motion/editor", { headers }),
    trusted,
    signal,
  );
  expect(fault?.status).toBe(404);
  expect(fault?.headers.get("cache-control")).toBe("private, no-store");
  const apiHeaders = {
    ...headers,
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    accept: "application/json",
  };
  const api = await controller.handle(
    new Request(origin + "/auth/me", { headers: apiHeaders }),
    trusted,
    signal,
  );
  expect(api?.status).toBe(404);
  for (const extra of [
    { authorization: "synthetic-program" },
    { origin: "https://other.example" },
    { "x-od-drill-fault": "500" },
  ]) {
    const request = new Request(origin + "/auth/me", { headers: { ...apiHeaders, ...extra } });
    expect(await controller.handle(request, trusted, signal)).toBeUndefined();
    expect(request.headers.get("x-od-drill-fault")).toBeNull();
  }
  for (const [path, gate] of [
    ["/motion/editor", untrusted],
    ["/motion/unknown", trusted],
    ["/motion/editor.js", trusted],
  ] as const) {
    const request = new Request(origin + path, { headers });
    expect(await controller.handle(request, gate, signal)).toBeUndefined();
    expect(request.headers.get("x-od-drill-fault")).toBeNull();
    expect(request.headers.get("x-od-drill-action")).toBeNull();
    expect(request.headers.get("cookie")).toBe("unrelated=keep");
  }
  const encoded = new Request(origin + "/api/example", {
    headers: {
      cookie: `om_session = %${token.charCodeAt(0).toString(16)}${token.slice(1)}; unrelated=keep`,
    },
  });
  await controller.handle(encoded, untrusted, signal);
  expect(encoded.headers.get("cookie")).toBe("unrelated=keep");
  const ordinary = new Request(origin + "/motion/editor", {
    headers: { ...headers, cookie: "om_session=ordinary; unrelated=keep" },
  });
  expect(await controller.handle(ordinary, trusted, signal)).toBeUndefined();
  expect(ordinary.headers.get("cookie")).toBe("om_session=ordinary; unrelated=keep");
});

it("sets synthetic authority availability only using the trusted fixed action", async () => {
  const { controller, login, grant, command, signal } = controllerSetup();
  const value = grant();
  const { token } = await login("synthetic-a", value);
  expect((await command("availability", { "x-od-drill-available": "0" }, untrusted))?.status).toBe(
    404,
  );
  expect((await command("availability", { "x-od-drill-available": "unknown" }))?.status).toBe(400);
  expect((await command("availability", { "x-od-drill-available": "0" }))?.status).toBe(204);
  await expect(controller.verify(token, value, signal)).rejects.toThrow(
    "Synthetic authority unavailable",
  );
  expect((await command("availability", { "x-od-drill-available": "1" }))?.status).toBe(204);
  expect(await controller.verify(token, value, signal)).toMatchObject({ state: "authenticated" });
});

it("sanitizes independently after controller teardown and never faults or mutates cookies when closed", async () => {
  const { controller, login, command, signal } = controllerSetup();
  const { cookie, token } = await login("synthetic-a");
  controller.close();
  const headers = new Headers({
    cookie: `om_session="${token}"; `,
    "X-OD-Drill-Fault": "404",
    "X-OD-Drill-Action": "issue",
  });
  stripSyntheticSession(headers);
  expect(headers.has("cookie")).toBe(false);
  expect(headers.has("x-od-drill-fault")).toBe(false);
  expect(headers.has("x-od-drill-action")).toBe(false);
  const request = new Request(origin + "/motion/editor", {
    headers: {
      cookie,
      "x-od-drill-fault": "404",
      "user-agent": "Mozilla/5.0 Chrome/100.0",
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
      "sec-fetch-site": "none",
      accept: "text/html",
    },
  });
  expect(await controller.handle(request, trusted, signal)).toBeUndefined();
  expect(request.headers.has("cookie")).toBe(false);
  const logout = await command("revoke", { cookie, "x-od-drill-revoke": "session" });
  expect(logout?.status).toBe(404);
  expect(logout?.headers.get("set-cookie")).toBeNull();
});

it("returns unavailable for aborted or failed controller authorization and revocation reads", async () => {
  const { controller, login, grant, gate, command, readGrant, revoke } = controllerSetup();
  const value = grant();
  const { cookie } = await login("synthetic-a");
  const binding = () => command("bind", { cookie, "x-od-drill-consent": "explicit" }, gate(value));
  readGrant.mockRejectedValueOnce(new Error("synthetic store unavailable"));
  expect((await binding())?.status).toBe(503);
  expect((await binding())?.status).toBe(204);
  const abort = new AbortController();
  abort.abort();
  const response = await controller.handle(
    new Request(origin + controlPath, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "sec-fetch-site": "same-origin",
        "x-od-drill-action": "revoke",
        "x-od-drill-revoke": "account",
      },
    }),
    trusted,
    abort.signal,
  );
  expect(response?.status).toBe(503);
  expect(revoke).not.toHaveBeenCalled();
  revoke.mockRejectedValueOnce(new Error("synthetic sink unavailable"));
  expect((await command("revoke", { cookie, "x-od-drill-revoke": "account" }))?.status).toBe(503);
});
