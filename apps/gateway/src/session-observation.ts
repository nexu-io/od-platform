import { createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";

interface Grant {
  proof: string;
  expiresAt: number;
}

interface VerifiedSession {
  accountHash: string;
  sessionHash: string;
  keyVersion: string;
  checkedAt: number;
  expiresAt: number;
}

export interface TestSessionObservation {
  authorize(cookie: string): Grant | undefined;
  verify(token: string, proof: string, signal: AbortSignal): Promise<VerifiedSession | undefined>;
  record(fact: VerifiedSession & { requestId: string }): boolean;
}

const documents = new Set(["/", "/motion", "/motion/", "/editor", "/motion/editor", "/settings"]);
const criticalApis = new Set([
  "/auth/me",
  "/motion-api/account/summary",
  "/motion-api/account/workspaces",
]);
const hash = /^[a-f0-9]{64}$/u;
const keyVersion = /^[a-z0-9-]{1,32}$/u;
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
  if (documents.has(path))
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

function valid(result: VerifiedSession, started: number, grant: Grant, now: number) {
  return (
    typeof result.accountHash === "string" &&
    hash.test(result.accountHash) &&
    typeof result.sessionHash === "string" &&
    hash.test(result.sessionHash) &&
    typeof result.keyVersion === "string" &&
    keyVersion.test(result.keyVersion) &&
    Number.isSafeInteger(result.checkedAt) &&
    Number.isSafeInteger(result.expiresAt) &&
    result.checkedAt >= started &&
    result.checkedAt <= now &&
    result.expiresAt > now &&
    grant.expiresAt > now
  );
}

type State = "authenticated" | "unknown";
const unknown: State = "unknown";

export function createTestSessionObserver(adapter: TestSessionObservation) {
  const secret = randomBytes(32);
  const flights = new Map<
    string,
    { result: Promise<VerifiedSession | undefined>; waiters: number; closed: boolean }
  >();
  let credits = 8;
  let refillAt = performance.now();
  let errors = 0;
  let openUntil = 0;
  const cooling = new Map<string, number>();

  function fail(key: string) {
    const now = performance.now();
    if (++errors >= 3) openUntil = now + 1_000;
    if (cooling.size >= 64) cooling.delete(cooling.keys().next().value ?? "");
    const expiry = now + 250;
    cooling.set(key, expiry);
    setTimeout(() => {
      if (cooling.get(key) === expiry) cooling.delete(key);
    }, 250).unref();
  }

  function launch(key: string, token: string, proof: string) {
    const now = performance.now();
    credits = Math.min(8, credits + (now - refillAt) * 0.008);
    refillAt = now;
    if (credits < 1 || flights.size >= 4 || openUntil > now || (cooling.get(key) ?? 0) > now)
      return;
    credits--;
    cooling.delete(key);
    const controller = new AbortController();
    const { promise, resolve } = Promise.withResolvers<VerifiedSession | undefined>();
    const flight = { result: promise, waiters: 0, closed: false };
    flights.set(key, flight);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      flight.closed = true;
      controller.abort();
      fail(key);
      resolve(undefined);
    }, deadlineMs);
    void Promise.resolve()
      .then(() => adapter.verify(token, proof, controller.signal))
      .then(
        (result) => {
          flight.closed = true;
          if (!timedOut) {
            if (performance.now() >= now + deadlineMs) {
              fail(key);
              resolve(undefined);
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
            resolve(undefined);
          }
        },
      )
      .finally(() => {
        clearTimeout(timer);
        flights.delete(key);
      });
    return flight;
  }

  async function inspect(cookie: string, requestId: string): Promise<State> {
    const started = Date.now();
    try {
      const grant = adapter.authorize(cookie);
      if (
        !grant ||
        typeof grant.proof !== "string" ||
        !grant.proof ||
        grant.proof.length > 4096 ||
        !Number.isSafeInteger(grant.expiresAt) ||
        grant.expiresAt <= started
      )
        return unknown;
      const token = sessionToken(cookie);
      if (!token) return unknown;
      const key = createHmac("sha256", secret)
        .update(JSON.stringify([token, grant.proof]))
        .digest("hex");
      const existing = flights.get(key);
      const flight = existing ?? launch(key, token, grant.proof);
      if (!flight || flight.closed || flight.waiters >= 16) return unknown;
      flight.waiters++;
      const result = await flight.result;
      if (!result || !valid(result, started + (existing ? 1 : 0), grant, Date.now()))
        return unknown;
      const accepted = adapter.record({
        requestId,
        accountHash: result.accountHash,
        sessionHash: result.sessionHash,
        keyVersion: result.keyVersion,
        checkedAt: result.checkedAt,
        expiresAt: Math.min(result.expiresAt, grant.expiresAt),
      });
      return accepted === true ? "authenticated" : unknown;
    } catch {
      return unknown;
    }
  }

  return (request: IncomingMessage, requestId: string) => {
    if (!eligible(request)) return;
    const cookie = request.headers.cookie;
    if (!cookie || cookie.length > 8192) return;
    return inspect(cookie, requestId);
  };
}
