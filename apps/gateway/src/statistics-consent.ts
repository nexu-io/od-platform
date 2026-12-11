import { randomBytes } from "node:crypto";
import {
  STATISTICS_CONSENT_COOKIE,
  STATISTICS_CONSENT_ORIGIN,
  STATISTICS_CONSENT_PATH,
  type StatisticsConsentStatus,
} from "../../../registry/statistics-consent.ts";
import type { ReleaseAudience } from "./pointers/model.ts";
import {
  clockSkewMs,
  choiceLifetimeMs,
  consentLifetimeMs,
  type consentKeys,
} from "./statistics-consent-keys.ts";

type Subject = ReleaseAudience["subject"];

export type ConsentRecord = {
  revision: string;
  granted: boolean;
  expiresAt: number;
  deleteAfter: number;
};

export interface StatisticsConsentStore {
  read(key: string, signal: AbortSignal): Promise<ConsentRecord | undefined>;
  compareAndSet(
    key: string,
    expected: string | undefined,
    value: ConsentRecord,
    signal: AbortSignal,
  ): Promise<boolean>;
}

export type SessionIdentity = { kind: "anonymous" } | { kind: "account"; id: string };

interface Settings {
  keys: ReturnType<typeof consentKeys>;
  store: StatisticsConsentStore;
  admit(request: Request): Promise<boolean>;
  session(request: Request): Promise<SessionIdentity | undefined>;
  approvedAccounts: ReadonlySet<string>;
  internalAccounts: ReadonlySet<string>;
  trustedCountry?(request: Request): string | undefined;
  now?: () => number;
}

const privacyHeaders = { "Cache-Control": "private, no-store" };
const empty = (status: number) => new Response(null, { status, headers: privacyHeaders });

function deniedTracking(request: Request) {
  return ["dnt", "sec-gpc"].some((name) => {
    const value = request.headers.get(name);
    return value !== null && value !== "0";
  });
}

function fixedTest(request: Request) {
  const url = new URL(request.url);
  return url.host === new URL(STATISTICS_CONSENT_ORIGIN).host;
}

function bounded<T>(limit: number, timeout: number) {
  let active = 0;
  return async (request: Request, fallback: T, work: (request: Request) => Promise<T>) => {
    if (active >= limit || request.signal.aborted) return fallback;
    active++;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]);
    let abort: (() => void) | undefined;
    try {
      const task = Promise.resolve()
        .then(() => {
          signal.throwIfAborted();
          return work(new Request(request, { signal }));
        })
        .catch(() => fallback)
        .finally(() => active--);
      const deadline = new Promise<T>((resolve) => {
        abort = () => resolve(fallback);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
      const result = await Promise.race([task, deadline]);
      return signal.aborted ? fallback : result;
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  };
}

export function createStatisticsConsent(settings: Settings) {
  const { keys, store, approvedAccounts, internalAccounts } = settings;
  const now = settings.now ?? Date.now;
  const runAudience = bounded<ReleaseAudience | undefined>(32, 1_200);
  const runChoice = bounded<Response>(16, 1_200);

  async function resolve(request: Request, issueVisitor: boolean) {
    if (!fixedTest(request) || !(await settings.admit(request))) return;
    request.signal.throwIfAborted();
    const cookie = request.headers.get("cookie") ?? "";
    if (cookie.length > 8192) return;
    const session = await settings.session(request);
    if (!session) throw new Error("Session authority unavailable");
    if (session.kind === "account") {
      if (!approvedAccounts.has(session.id)) return;
      return {
        subject: session as Subject,
        issuedAt: undefined,
        expiresAt: undefined,
        cookie: undefined,
      };
    }
    const values = cookie
      .split(";")
      .map((part) => part.trim())
      .filter(
        (part) =>
          part.split("=", 1)[0]?.trim().toLowerCase() === STATISTICS_CONSENT_COOKIE.toLowerCase(),
      );
    const time = now();
    if (values.length) {
      if (values.length !== 1 || !values[0]?.startsWith(`${STATISTICS_CONSENT_COOKIE}=`))
        throw new Error("Invalid visitor cookie");
      const visitor = keys.verifyVisitor(
        values[0].slice(STATISTICS_CONSENT_COOKIE.length + 1),
        time,
      );
      if (visitor)
        return {
          subject: { kind: "visitor", id: visitor.id } as Subject,
          issuedAt: visitor.issuedAt,
          expiresAt: visitor.expiresAt,
          cookie: undefined,
        };
      if (!issueVisitor) return;
    }
    if (!issueVisitor) return;
    const id = keys.newVisitor();
    const expiresAt = time + choiceLifetimeMs;
    return {
      subject: { kind: "visitor", id } as Subject,
      issuedAt: time,
      expiresAt,
      cookie: keys.visitorCookie(id, time, expiresAt, time),
    };
  }

  async function audience(request: Request): Promise<ReleaseAudience | undefined> {
    if (deniedTracking(request)) return;
    return runAudience(request, undefined, async (current) => {
      const found = await resolve(current, false);
      if (!found) return;
      const record = await store.read(keys.subjectKey(found.subject), current.signal);
      const time = now();
      if (
        !record?.granted ||
        record.expiresAt <= time ||
        record.expiresAt > time + consentLifetimeMs + clockSkewMs ||
        (found.expiresAt !== undefined && found.expiresAt <= time)
      )
        return;
      const country = settings.trustedCountry?.(request);
      return {
        statisticsConsent: true,
        subject: found.subject,
        ...(found.subject.kind === "account" &&
          internalAccounts.has(found.subject.id) && { internal: true }),
        ...(country && /^[A-Z]{2}$/u.test(country) && { country }),
      };
    });
  }

  async function choice(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.pathname !== STATISTICS_CONSENT_PATH ||
      url.search ||
      request.headers.get("sec-fetch-site") !== "same-origin" ||
      (request.method !== "GET" && request.method !== "POST") ||
      (request.method === "POST" &&
        (request.headers.get("origin") !== STATISTICS_CONSENT_ORIGIN ||
          ![null, "0"].includes(request.headers.get("content-length")) ||
          request.headers.has("transfer-encoding")))
    )
      return empty(404);
    return runChoice(request, empty(503), async (current) => {
      const found = await resolve(current, request.method === "GET");
      if (!found) return empty(404);
      const key = keys.subjectKey(found.subject);
      const record = await store.read(key, current.signal);
      const time = now();
      if (found.expiresAt !== undefined && found.expiresAt <= time) return empty(409);
      if (request.method === "GET") {
        const status: StatisticsConsentStatus = {
          granted:
            !!record?.granted &&
            record.expiresAt > time &&
            record.expiresAt <= time + consentLifetimeMs + clockSkewMs,
          blocked: deniedTracking(current),
          revision: keys.revision(key, record?.revision, time),
        };
        const headers = new Headers(privacyHeaders);
        if (found.cookie) headers.set("Set-Cookie", found.cookie);
        return Response.json(status, { headers });
      }
      const action = current.headers.get("x-od-statistics-choice");
      const revision = current.headers.get("x-od-statistics-revision") ?? "";
      if ((action !== "grant" && action !== "revoke") || revision.length > 256) return empty(400);
      if (action === "grant" && deniedTracking(current)) return empty(403);
      if (!keys.verifyRevision(revision, key, record?.revision, time)) return empty(409);
      const expiresAt = action === "grant" ? (found.issuedAt ?? time) + consentLifetimeMs : time;
      if (action === "grant" && expiresAt <= time) return empty(409);
      const value = {
        revision: randomBytes(32).toString("base64url"),
        granted: action === "grant",
        expiresAt,
        deleteAfter: Math.ceil((expiresAt + choiceLifetimeMs + 2 * clockSkewMs) / 1000),
      };
      current.signal.throwIfAborted();
      if (!(await store.compareAndSet(key, record?.revision, value, current.signal)))
        return empty(409);
      const headers = new Headers(privacyHeaders);
      if (found.subject.kind === "visitor" && found.issuedAt !== undefined && value.granted)
        headers.set(
          "Set-Cookie",
          keys.visitorCookie(found.subject.id, found.issuedAt, expiresAt, now()),
        );
      return new Response(null, { status: 204, headers });
    });
  }

  return { audience, choice };
}
