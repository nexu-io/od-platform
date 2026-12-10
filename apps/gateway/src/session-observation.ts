import { createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { classifyClient } from "./client-classifier.ts";

interface SessionGrant {
  grantHash: string;
  grantKeyVersion: number;
  generation: number;
  visitorHash: string;
  keyVersion: number;
  issuedAtMs: number;
  absoluteExpiresAtMs: number;
  expiresAtMs: number;
  accountLinkAllowed: boolean;
}

export type SyntheticGate =
  | { trustedSynthetic: false }
  | { trustedSynthetic: true; grant: SessionGrant | null };

export type VerifiedSession =
  | { state: "unknown" }
  | {
      state: "authenticated";
      accountHash: string;
      sessionHash: string;
      keyVersion: number;
      checkedAtMs: number;
      expiresAtMs: number;
      accountGeneration: number;
    };

type AuthorityGrant = Pick<
  SessionGrant,
  "grantHash" | "grantKeyVersion" | "generation" | "keyVersion"
>;

export interface TestSessionObservation {
  gate(request: IncomingMessage, eventTimeMs: number): SyntheticGate;
  verify(token: string, grant: AuthorityGrant, signal: AbortSignal): Promise<VerifiedSession>;
}

const documents = new Set(["/", "/motion", "/motion/", "/editor", "/motion/editor", "/settings"]);
const criticalApis = new Set([
  "/auth/me",
  "/motion-api/account/summary",
  "/motion-api/account/workspaces",
]);
const hash = /^[a-f0-9]{64}$/u;
const epochMs = 30 * 86_400_000;
const session = /^om_session=([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/u;
const deadlineMs = 75;

function eligible(request: IncomingMessage) {
  const { headers } = request;
  if (
    headers.host !== "apps-test.powerformer.net" ||
    request.method !== "GET" ||
    headers.authorization !== undefined ||
    (headers.origin !== undefined && headers.origin !== "https://apps-test.powerformer.net") ||
    headers["sec-gpc"] !== undefined ||
    headers.dnt !== undefined
  )
    return false;
  const path = request.url?.split("?", 1)[0] ?? "";
  const document = documents.has(path);
  if (!document && !criticalApis.has(path)) return false;
  const client = classifyClient(path, document ? "motion_web" : "motion_api", (name) => {
    const value = headers[name];
    return typeof value === "string" ? value : undefined;
  });
  if (client.client_type !== "browser_likely" || client.classification_conflict) return false;
  if (document)
    return (
      headers["sec-fetch-mode"] === "navigate" &&
      headers["sec-fetch-dest"] === "document" &&
      (headers["sec-fetch-site"] === "same-origin" || headers["sec-fetch-site"] === "none") &&
      headers.accept?.includes("text/html")
    );
  return (
    criticalApis.has(path) &&
    headers["sec-fetch-site"] === "same-origin" &&
    headers["sec-fetch-dest"] === "empty" &&
    (headers["sec-fetch-mode"] === "cors" || headers["sec-fetch-mode"] === "same-origin")
  );
}

function sessionToken(cookie: string) {
  const candidates = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => /^om_session\s*=/u.test(part));
  return candidates.length === 1 ? session.exec(candidates[0] ?? "")?.[1] : undefined;
}

function positive(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function validGrant(grant: SessionGrant, eventTimeMs: number, now: number) {
  return (
    grant.accountLinkAllowed === true &&
    typeof grant.grantHash === "string" &&
    hash.test(grant.grantHash) &&
    typeof grant.visitorHash === "string" &&
    hash.test(grant.visitorHash) &&
    grant.grantHash !== grant.visitorHash &&
    positive(grant.grantKeyVersion) &&
    positive(grant.generation) &&
    positive(eventTimeMs) &&
    eventTimeMs <= now &&
    grant.keyVersion === 1 + Math.floor(eventTimeMs / epochMs) &&
    positive(grant.issuedAtMs) &&
    grant.issuedAtMs <= eventTimeMs &&
    positive(grant.absoluteExpiresAtMs) &&
    grant.absoluteExpiresAtMs <= grant.issuedAtMs + epochMs &&
    positive(grant.expiresAtMs) &&
    grant.expiresAtMs <= grant.absoluteExpiresAtMs &&
    grant.expiresAtMs > now
  );
}

function valid(result: VerifiedSession, started: number, grant: SessionGrant, now: number) {
  return (
    result.state === "authenticated" &&
    typeof result.accountHash === "string" &&
    hash.test(result.accountHash) &&
    typeof result.sessionHash === "string" &&
    hash.test(result.sessionHash) &&
    result.accountHash !== result.sessionHash &&
    result.accountHash !== grant.grantHash &&
    result.accountHash !== grant.visitorHash &&
    result.sessionHash !== grant.grantHash &&
    result.sessionHash !== grant.visitorHash &&
    result.keyVersion === grant.keyVersion &&
    positive(result.accountGeneration) &&
    positive(result.checkedAtMs) &&
    positive(result.expiresAtMs) &&
    result.checkedAtMs >= started &&
    result.checkedAtMs <= now &&
    result.expiresAtMs > now &&
    grant.expiresAtMs > now
  );
}

const unknown: VerifiedSession = Object.freeze({ state: "unknown" });

export function createTestSessionObserver(verify: TestSessionObservation["verify"]) {
  const secret = randomBytes(32);
  const flights = new Map<
    string,
    { result: Promise<VerifiedSession>; waiters: number; closed: boolean }
  >();
  let credits = 8;
  let refillAt = performance.now();
  let errors = 0;
  let lastErrorAt = -Infinity;
  let openUntil = 0;
  const cooling = new Map<string, number>();

  function fail(key: string) {
    const now = performance.now();
    if (errors < 3 && now - lastErrorAt > 1_000) errors = 0;
    lastErrorAt = now;
    errors = Math.min(3, errors + 1);
    if (errors === 3) openUntil = now + 1_000;
    if (cooling.size >= 64) cooling.delete(cooling.keys().next().value ?? "");
    const expiry = now + 250;
    cooling.set(key, expiry);
    setTimeout(() => {
      if (cooling.get(key) === expiry) cooling.delete(key);
    }, 250).unref();
  }

  function launch(key: string, token: string, grant: AuthorityGrant) {
    const now = performance.now();
    credits = Math.min(8, credits + (now - refillAt) * 0.008);
    refillAt = now;
    if (
      credits < 1 ||
      flights.size >= 4 ||
      openUntil > now ||
      (errors >= 3 && flights.size > 0) ||
      (cooling.get(key) ?? 0) > now
    )
      return;
    credits--;
    cooling.delete(key);
    const controller = new AbortController();
    const { promise, resolve } = Promise.withResolvers<VerifiedSession>();
    const flight = { result: promise, waiters: 0, closed: false };
    flights.set(key, flight);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      flight.closed = true;
      controller.abort();
      fail(key);
      resolve(unknown);
    }, deadlineMs);
    void Promise.resolve()
      .then(() => {
        try {
          return verify(token, grant, controller.signal);
        } finally {
          token = "";
        }
      })
      .then(
        (result) => {
          flight.closed = true;
          if (!timedOut) {
            if (performance.now() >= now + deadlineMs) {
              fail(key);
              resolve(unknown);
            } else {
              errors = 0;
              resolve(result);
            }
          }
        },
        () => {
          flight.closed = true;
          if (!timedOut) {
            fail(key);
            resolve(unknown);
          }
        },
      )
      .finally(() => {
        clearTimeout(timer);
        flights.delete(key);
      });
    return flight;
  }

  async function inspect(
    request: IncomingMessage,
    eventTimeMs: number,
    readGate: () => SyntheticGate,
  ): Promise<VerifiedSession> {
    try {
      const gate = readGate();
      const grant = gate.trustedSynthetic === true ? gate.grant : null;
      if (!grant || !validGrant(grant, eventTimeMs, Date.now())) return unknown;
      const cookie = request.headers.cookie;
      if (!cookie || cookie.length > 8192) return unknown;
      const token = sessionToken(cookie);
      if (!token) return unknown;
      const authorityGrant = {
        grantHash: grant.grantHash,
        grantKeyVersion: grant.grantKeyVersion,
        generation: grant.generation,
        keyVersion: grant.keyVersion,
      };
      const key = createHmac("sha256", secret)
        .update(JSON.stringify([token, authorityGrant]))
        .digest("hex");
      const existing = flights.get(key);
      const joinedAt = Date.now();
      const flight = existing ?? launch(key, token, authorityGrant);
      if (!flight || flight.closed || flight.waiters >= 16) return unknown;
      flight.waiters++;
      const result = await flight.result;
      if (
        result.state !== "authenticated" ||
        grant.generation !== authorityGrant.generation ||
        grant.grantHash !== authorityGrant.grantHash ||
        grant.grantKeyVersion !== authorityGrant.grantKeyVersion ||
        !validGrant(grant, eventTimeMs, Date.now()) ||
        !valid(result, joinedAt + (existing ? 1 : 0), grant, Date.now())
      )
        return unknown;
      return {
        state: "authenticated",
        accountHash: result.accountHash,
        sessionHash: result.sessionHash,
        keyVersion: result.keyVersion,
        accountGeneration: result.accountGeneration,
        checkedAtMs: result.checkedAtMs,
        expiresAtMs: Math.min(result.expiresAtMs, grant.expiresAtMs),
      };
    } catch {
      return unknown;
    }
  }

  return (request: IncomingMessage, eventTimeMs: number, readGate: () => SyntheticGate) => {
    if (!eligible(request)) return;
    return inspect(request, eventTimeMs, readGate);
  };
}

interface SyntheticAccountState {
  generation: number;
  allowed: boolean;
  revokedAtMs: number;
  pendingRevocation: boolean;
}

interface FixtureBinding {
  grantHash: string;
  grantKeyVersion: number;
  generation: number;
  accountGeneration: number;
}

interface FixtureSession {
  account: string;
  sessionId: string;
  expiresAtMs: number;
  binding?: FixtureBinding;
  timer: NodeJS.Timeout;
}

interface SyntheticAuthoritySettings {
  deployment: string;
  origin: string;
  enabled?: boolean;
  readGrant(
    grantHash: string,
    grantKeyVersion: number,
    signal: AbortSignal,
  ): Promise<SessionGrant | null>;
}

const syntheticSessionTtlMs = 30 * 60_000;
const maxSyntheticSessions = 128;
const syntheticAccountIds = ["synthetic-a", "synthetic-b"];
const syntheticMarker = Buffer.from("ODDRILL1");

function analysisEpoch(time: number) {
  return 1 + Math.floor(time / epochMs);
}

/** @internal The isolated synthetic drill imports this; normal gateway startup does not. */
export function createSyntheticSessionAuthority(settings: SyntheticAuthoritySettings) {
  if (
    settings.deployment !== "test" ||
    settings.origin !== "https://apps-test.powerformer.net" ||
    settings.enabled !== true
  )
    return;
  const keys = {
    account: randomBytes(32),
    session: randomBytes(32),
    lookup: randomBytes(32),
  };
  const accounts = new Map<string, SyntheticAccountState>(
    syntheticAccountIds.map((id) => [
      id,
      { generation: 1, allowed: true, revokedAtMs: 0, pendingRevocation: false },
    ]),
  );
  const sessions = new Map<string, FixtureSession>();
  let available = true;
  let closed = false;

  function lookupKey(token: string) {
    return createHmac("sha256", keys.lookup).update(token).digest("hex");
  }

  function identityHash(purpose: "account" | "session", version: number, id: string) {
    const epochKey = createHmac("sha256", keys[purpose])
      .update(JSON.stringify(["od-traffic-key-v1", "test", purpose, version]))
      .digest();
    return createHmac("sha256", epochKey)
      .update(JSON.stringify(["od-traffic-v1", "test", purpose, version, "motion-synthetic", id]))
      .digest("hex");
  }

  function active(token: string) {
    if (
      closed ||
      typeof token !== "string" ||
      token.length !== 43 ||
      !session.test(`om_session=${token}`) ||
      !Buffer.from(token, "base64url").subarray(0, syntheticMarker.length).equals(syntheticMarker)
    )
      return;
    const key = lookupKey(token);
    const entry = sessions.get(key);
    if (entry && entry.expiresAtMs > Date.now()) return { key, entry };
  }

  function remove(key: string) {
    const entry = sessions.get(key);
    if (entry) clearTimeout(entry.timer);
    return sessions.delete(key);
  }

  function issue(account: string, gate: SyntheticGate) {
    if (
      closed ||
      gate.trustedSynthetic !== true ||
      !accounts.has(account) ||
      sessions.size >= maxSyntheticSessions
    )
      return;
    const token = Buffer.concat([
      syntheticMarker,
      randomBytes(32 - syntheticMarker.length),
    ]).toString("base64url");
    const key = lookupKey(token);
    if (sessions.has(key)) return;
    const expiresAtMs = Date.now() + syntheticSessionTtlMs;
    const timer = setTimeout(() => remove(key), syntheticSessionTtlMs).unref();
    sessions.set(key, {
      account,
      sessionId: randomBytes(16).toString("hex"),
      expiresAtMs,
      timer,
    });
    return { token, expiresAtMs };
  }

  async function readCurrent(envelope: AuthorityGrant, signal: AbortSignal) {
    if (signal.aborted) return;
    const grant = await settings.readGrant(envelope.grantHash, envelope.grantKeyVersion, signal);
    const now = Date.now();
    if (
      !signal.aborted &&
      grant &&
      grant.grantHash === envelope.grantHash &&
      grant.grantKeyVersion === envelope.grantKeyVersion &&
      grant.generation === envelope.generation &&
      grant.keyVersion === envelope.keyVersion &&
      validGrant(grant, Math.min(now, envelope.keyVersion * epochMs - 1), now)
    )
      return grant;
  }

  async function bind(
    token: string,
    gate: SyntheticGate,
    explicitConsent: boolean,
    signal: AbortSignal,
  ) {
    const grant = gate.trustedSynthetic === true && gate.grant ? { ...gate.grant } : null;
    const found = grant && active(token);
    const now = Date.now();
    if (!grant || !found || typeof explicitConsent !== "boolean" || !validGrant(grant, now, now))
      return false;
    const { entry } = found;
    const account = accounts.get(entry.account);
    if (!account || grant.issuedAtMs <= account.revokedAtMs) return false;
    const generation = account.generation;
    const previousBinding = entry.binding;
    const current = await readCurrent(grant, signal);
    if (
      !current ||
      signal.aborted ||
      sessions.get(found.key) !== entry ||
      entry.expiresAtMs <= Date.now() ||
      current.expiresAtMs <= Date.now() ||
      entry.binding !== previousBinding ||
      account.generation !== generation ||
      current.issuedAtMs !== grant.issuedAtMs ||
      current.absoluteExpiresAtMs !== grant.absoluteExpiresAtMs ||
      current.visitorHash !== grant.visitorHash
    )
      return false;
    if (!account.allowed) {
      if (!explicitConsent || account.pendingRevocation || !positive(account.generation + 1))
        return false;
      account.generation++;
      account.allowed = true;
    }
    entry.binding = {
      grantHash: current.grantHash,
      grantKeyVersion: current.grantKeyVersion,
      generation: current.generation,
      accountGeneration: account.generation,
    };
    return true;
  }

  function revokeSession(token: string, gate: SyntheticGate) {
    const found = gate.trustedSynthetic === true && active(token);
    return Boolean(found && remove(found.key));
  }

  function revokeAccount(token: string, gate: SyntheticGate) {
    const found = gate.trustedSynthetic === true && active(token);
    const account = found && accounts.get(found.entry.account);
    if (!account || !found) return;
    if (account.allowed) {
      const generation = account.generation + 1;
      account.allowed = false;
      if (!positive(generation)) return;
      account.generation = generation;
      account.revokedAtMs = Date.now();
      account.pendingRevocation = true;
    }
    const current = analysisEpoch(account.revokedAtMs);
    const first = analysisEpoch(Math.max(1, account.revokedAtMs - 7 * 86_400_000));
    return Array.from({ length: current - first + 1 }, (_, offset) => {
      const keyVersion = first + offset;
      return {
        purpose: "account" as const,
        hash: identityHash("account", keyVersion, found.entry.account),
        keyVersion,
        revokedAtMs: account.revokedAtMs,
        generation: account.generation,
      };
    });
  }

  function confirmAccountRevocation(token: string, generation: number, gate: SyntheticGate) {
    const found = gate.trustedSynthetic === true && active(token);
    const account = found && accounts.get(found.entry.account);
    if (!account || account.allowed || account.generation !== generation) return false;
    account.pendingRevocation = false;
    return true;
  }

  function setAvailable(value: boolean, gate: SyntheticGate) {
    if (closed || gate.trustedSynthetic !== true || typeof value !== "boolean") return false;
    available = value;
    return true;
  }

  const verify: TestSessionObservation["verify"] = async (token, envelope, signal) => {
    const found = active(token);
    const binding = found?.entry.binding;
    const account = found && accounts.get(found.entry.account);
    if (
      !found ||
      !binding ||
      !account?.allowed ||
      binding.accountGeneration !== account.generation ||
      binding.grantHash !== envelope.grantHash ||
      binding.grantKeyVersion !== envelope.grantKeyVersion ||
      binding.generation !== envelope.generation ||
      !positive(envelope.keyVersion) ||
      envelope.keyVersion < analysisEpoch(Math.max(1, Date.now() - 7 * 86_400_000)) ||
      envelope.keyVersion > analysisEpoch(Date.now()) ||
      signal.aborted
    )
      return unknown;
    if (!available) throw new Error("Synthetic authority unavailable");
    const grant = await readCurrent(envelope, signal);
    const now = Date.now();
    if (!available) throw new Error("Synthetic authority unavailable");
    if (
      signal.aborted ||
      sessions.get(found.key) !== found.entry ||
      found.entry.binding !== binding ||
      found.entry.expiresAtMs <= now ||
      !account.allowed ||
      account.generation !== binding.accountGeneration ||
      !grant ||
      grant.issuedAtMs <= account.revokedAtMs ||
      grant.expiresAtMs <= now
    )
      return unknown;
    return {
      state: "authenticated",
      accountHash: identityHash("account", envelope.keyVersion, found.entry.account),
      sessionHash: identityHash("session", envelope.keyVersion, found.entry.sessionId),
      keyVersion: envelope.keyVersion,
      accountGeneration: account.generation,
      checkedAtMs: now,
      expiresAtMs: Math.min(found.entry.expiresAtMs, grant.expiresAtMs),
    };
  };

  function close() {
    closed = true;
    for (const key of sessions.keys()) remove(key);
    for (const key of Object.values(keys)) key.fill(0);
  }

  return {
    issue,
    bind,
    revokeSession,
    revokeAccount,
    confirmAccountRevocation,
    setAvailable,
    verify,
    close,
  };
}
