import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Env, Hono } from "hono";
import {
  VISITOR_CONSENT_PATH,
  VISITOR_CONSENT_TEST_ORIGIN,
  type SyntheticGate,
} from "../../../registry/visitor-consent.ts";
import { noteGatewayRoute } from "./request-observation.ts";
import {
  COOKIE_AGE_MS,
  createSyntheticVisitorKeys,
  visitorGrantAuthority,
  type SharedGrantSettings,
} from "./visitor-grants.ts";

const PREFERENCE = "__Host-od-consent";
const VISITOR = "__Host-od-vid";
const GATE = "X-OD-Synthetic-Consent";
const COOKIE_AGE = COOKIE_AGE_MS / 1000;
const PRIVATE = { "Cache-Control": "private, no-store" };
const visitorFormat = /^[a-f0-9]{32}\.\d{1,11}$/u;
const issuedAt = (payload: string) => Number(payload.split(".")[1]) * 1000;
const denied = (request: Request) =>
  request.headers.get("DNT") === "1" || request.headers.get("Sec-GPC") === "1";

export type VisitorConsentSettings = { origin: string; gate: string; shared?: SharedGrantSettings };

function matches(left: string, right: string) {
  return left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function cookieValues(request: Request, name: string) {
  return (request.headers.get("cookie") ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair.split("=", 1)[0]?.trim() === name)
    .map((pair) => (pair.startsWith(`${name}=`) ? pair.slice(name.length + 1) : ""));
}

function readCookie(request: Request, name: string) {
  const values = cookieValues(request, name);
  if (values.length === 1) return values[0];
}

export function reservedVisitorCookie(name: string) {
  return name === PREFERENCE || name === VISITOR;
}

export function stripSyntheticConsentHeader(headers: Headers) {
  headers.delete(GATE);
}

function writeCookie<E extends Env>(c: Context<E>, name: string, value: string, age: number) {
  c.header(
    "Set-Cookie",
    `${name}=${value}; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax; Path=/`,
    { append: true },
  );
}

function consentOrigin(deployment: string, settings: VisitorConsentSettings | undefined) {
  if (
    !settings ||
    (settings.shared && deployment !== "test") ||
    !/^[a-f0-9]{64}$/u.test(settings.gate)
  )
    return;
  const origin = URL.parse(settings.origin);
  if (origin?.origin !== settings.origin) return;
  if (deployment === "test" && origin.origin === VISITOR_CONSENT_TEST_ORIGIN) return origin;
  if (deployment === "local" && origin.protocol === "http:" && origin.hostname === "localhost")
    return origin;
}

export function registerVisitorConsent<E extends Env>(
  app: Hono<E>,
  deployment: string,
  settings?: VisitorConsentSettings,
  clock = Date.now,
) {
  const origin = consentOrigin(deployment, settings);
  const standalone = settings?.shared
    ? undefined
    : createSyntheticVisitorKeys(deployment, settings, clock);
  const secret = settings?.shared
    ? settings.shared.cookieSigningKey
    : (standalone?.cookieSigningKey ?? randomBytes(32));
  const signingReady = secret instanceof Uint8Array && secret.byteLength >= 32;
  const grants = visitorGrantAuthority(clock, settings?.shared, standalone?.keys);
  const now = () => Math.floor(clock() / 1000);
  const mac = (purpose: string, value: string) =>
    createHmac("sha256", secret).update(purpose).update("\0").update(value).digest("hex");
  const sign = (purpose: string, payload: string) => `${payload}.${mac(purpose, payload)}`;
  function verify(purpose: string, value: string | undefined, format: RegExp) {
    if (!signingReady || !value || value.length > 200) return;
    const split = value.lastIndexOf(".");
    const payload = value.slice(0, split);
    const signature = value.slice(split + 1);
    if (split < 0 || !format.test(payload) || !/^[a-f0-9]{64}$/u.test(signature)) return;
    if (matches(mac(purpose, payload), signature)) return payload;
  }
  function trusted(request: Request) {
    const header = request.headers.get(GATE);
    return (
      !!origin &&
      !!settings &&
      new URL(request.url).host === origin.host &&
      !!header &&
      /^[a-f0-9]{64}$/u.test(header) &&
      matches(header, settings.gate)
    );
  }
  async function visitor(request: Request, eventTimeMs: number, action?: string) {
    if (
      !signingReady ||
      !Number.isSafeInteger(eventTimeMs) ||
      eventTimeMs < 0 ||
      eventTimeMs > clock() ||
      denied(request)
    )
      return;
    const preference = verify(
      "preference",
      readCookie(request, PREFERENCE),
      /^1\.1\.[01]\.\d{1,11}\.\d{1,11}\.[1-9]\d{0,15}$/u,
    );
    if (!preference) return;
    const [, , choice, start, end, revision] = preference.split(".");
    const issued = Number(start);
    const expires = Number(end);
    const generation = Number(revision);
    if (
      issued * 1000 > eventTimeMs ||
      expires <= issued ||
      expires > issued + COOKIE_AGE ||
      now() >= expires ||
      !Number.isSafeInteger(generation)
    )
      return;
    const payload = verify("visitor", readCookie(request, VISITOR), visitorFormat);
    if (!payload || payload.split(".")[1] !== start) return;
    const grant = await grants.read(payload, issuedAt(payload));
    if (grant === undefined) return null;
    if (
      !grant ||
      grant.expiresAtMs <= clock() ||
      grant.absoluteExpiresAtMs !== expires * 1000 ||
      grant.generation !== generation ||
      grant.accountLinkAllowed !== (choice === "1")
    )
      return;
    if (action === "unlink" && grant.accountLinkAllowed)
      return grant.expiresAtMs > clock() ? { payload, grant, changed: false } : undefined;
    const active = await grants.refresh(
      grant,
      payload,
      eventTimeMs,
      action === "link" ? true : grant.accountLinkAllowed,
    );
    if (active) return { payload, grant: active, changed: active.generation !== grant.generation };
    return null;
  }
  async function revoke(request: Request) {
    let complete = true;
    for (const value of new Set(cookieValues(request, VISITOR))) {
      const payload = verify("visitor", value, visitorFormat);
      if (!payload) {
        if (settings?.shared && value) complete = false;
      } else if (!(await grants.revoke(payload, issuedAt(payload)))) complete = false;
    }
    return complete;
  }

  function preferenceCookie(
    c: Context<E>,
    issued: number,
    expires: number,
    choice: boolean,
    generation: number,
    age = expires - now(),
  ) {
    writeCookie(
      c,
      PREFERENCE,
      sign("preference", `1.1.${Number(choice)}.${issued}.${expires}.${generation}`),
      Math.max(0, age),
    );
  }
  function clear(c: Context<E>) {
    writeCookie(c, PREFERENCE, "", 0);
    writeCookie(c, VISITOR, "", 0);
  }
  async function issue(c: Context<E>, originalExpiry?: number) {
    const at = now();
    const expires = originalExpiry ?? at + COOKIE_AGE;
    const payload = `${randomBytes(16).toString("hex")}.${at}`;
    if (!(await grants.create(payload, at * 1000, expires * 1000))) {
      if (originalExpiry !== undefined) clear(c);
      return c.json({ state: "unknown" }, 503, PRIVATE);
    }
    preferenceCookie(c, at, expires, false, 1, expires - at);
    writeCookie(c, VISITOR, sign("visitor", payload), expires - at);
    return c.json({ state: "active" }, 200, PRIVATE);
  }
  app.all(VISITOR_CONSENT_PATH, async (c) => {
    noteGatewayRoute(c);
    const request = c.req.raw;
    const url = new URL(c.req.url);
    if (
      !trusted(request) ||
      c.req.method !== "POST" ||
      url.pathname !== VISITOR_CONSENT_PATH ||
      url.search !== "" ||
      request.headers.get("Origin") !== origin?.origin ||
      request.headers.get("Sec-Fetch-Site") !== "same-origin"
    )
      return c.json({ state: "unknown" }, 404, PRIVATE);

    const action = request.headers.get("X-OD-Consent-Action");
    if (!signingReady)
      return c.json({ state: "unknown" }, action === "bootstrap" ? 200 : 503, PRIVATE);
    if (action === "withdraw" || action === "logout" || action === "switch") {
      if (!(await revoke(request))) return c.json({ state: "unknown" }, 503, PRIVATE);
      clear(c);
      return c.json({ state: "unknown" }, 200, PRIVATE);
    }
    if (
      action !== "accept" &&
      action !== "bootstrap" &&
      (!(action === "link" || action === "unlink") || !settings?.shared)
    )
      return c.json({ state: "unknown" }, 400, PRIVATE);
    if (denied(request) && action !== "unlink") return c.json({ state: "unknown" }, 200, PRIVATE);
    const active = await visitor(request, clock(), action ?? undefined);
    if (active) {
      if (action === "unlink" && active.grant.accountLinkAllowed) {
        if (!(await revoke(request))) return c.json({ state: "unknown" }, 503, PRIVATE);
        return issue(c, active.grant.absoluteExpiresAtMs / 1000);
      }
      if (action === "link" && active.changed)
        preferenceCookie(
          c,
          active.grant.issuedAtMs / 1000,
          active.grant.absoluteExpiresAtMs / 1000,
          true,
          active.grant.generation,
        );
      return c.json({ state: "active" }, 200, PRIVATE);
    }
    if (action === "unlink") {
      if (!(await revoke(request))) return c.json({ state: "unknown" }, 503, PRIVATE);
      clear(c);
      return c.json({ state: "unknown" }, 200, PRIVATE);
    }
    if (action !== "accept")
      return c.json(
        { state: "unknown" },
        action === "link" && active === null ? 503 : 200,
        PRIVATE,
      );
    if (!(await revoke(request))) return c.json({ state: "unknown" }, 503, PRIVATE);
    return issue(c);
  });

  return async (
    request: Request,
    eventTimeMs: number,
    eligible: boolean,
  ): Promise<SyntheticGate> => {
    if (
      !settings?.shared ||
      !eligible ||
      !trusted(request) ||
      new URL(request.url).pathname === VISITOR_CONSENT_PATH
    )
      return { trustedSynthetic: false };
    if (request.headers.has("Authorization")) return { trustedSynthetic: true, grant: null };
    const site = request.headers.get("Sec-Fetch-Site");
    const source = request.headers.get("Origin");
    const browser =
      (site === "same-origin" && (!source || source === origin?.origin)) ||
      (site === "none" &&
        request.method === "GET" &&
        request.headers.get("Sec-Fetch-Dest") === "document" &&
        !source);
    const active = browser ? await visitor(request, eventTimeMs) : undefined;
    return { trustedSynthetic: true, grant: active?.grant ?? null };
  };
}
