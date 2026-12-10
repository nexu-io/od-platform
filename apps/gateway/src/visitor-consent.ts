import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Env, Hono } from "hono";
import { VISITOR_CONSENT_PATH } from "../../../registry/visitor-consent.ts";
import { noteGatewayRoute } from "./request-observation.ts";

const PREFERENCE = "__Host-od-consent";
const VISITOR = "__Host-od-vid";
const GATE = "X-OD-Synthetic-Consent";
const COOKIE_AGE = 30 * 24 * 60 * 60;
const GRANT_AGE = 7 * 24 * 60 * 60;
const MAX_GRANTS = 1_000;
const PRIVATE = { "Cache-Control": "private, no-store" };

export type VisitorConsentSettings = { origin: string; gate: string };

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
  if (!settings || !/^[a-f0-9]{64}$/u.test(settings.gate)) return;
  const origin = URL.parse(settings.origin);
  if (origin?.origin !== settings.origin) return;
  if (deployment === "test" && origin.origin === "https://apps-test.powerformer.net") return origin;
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
  const secret = randomBytes(32);
  const grants = new Map<string, { expires: number; idle: number; timer: NodeJS.Timeout }>();
  const now = () => Math.floor(clock() / 1000);
  const mac = (purpose: string, value: string) =>
    createHmac("sha256", secret).update(purpose).update("\0").update(value).digest("hex");
  const sign = (purpose: string, payload: string) => `${payload}.${mac(purpose, payload)}`;
  function verify(purpose: string, value: string | undefined, format: RegExp) {
    if (!value || value.length > 200) return;
    const split = value.lastIndexOf(".");
    const payload = value.slice(0, split);
    const signature = value.slice(split + 1);
    if (split < 0 || !format.test(payload) || !/^[a-f0-9]{64}$/u.test(signature)) return;
    if (matches(mac(purpose, payload), signature)) return payload;
  }
  function remove(key: string) {
    const entry = grants.get(key);
    if (entry) clearTimeout(entry.timer);
    grants.delete(key);
  }
  function authorize(key: string, expires: number, at: number) {
    remove(key);
    const idle = Math.min(expires, at + GRANT_AGE);
    const timer = setTimeout(() => remove(key), (idle - at) * 1000).unref();
    grants.set(key, { expires, idle, timer });
  }
  function visitor(request: Request, at: number) {
    const preference = verify(
      "preference",
      readCookie(request, PREFERENCE),
      /^1\.1\.0\.\d{1,11}\.\d{1,11}$/u,
    );
    if (!preference) return;
    const [, , , start, end] = preference.split(".");
    const issued = Number(start);
    const expires = Number(end);
    if (issued > at || expires !== issued + COOKIE_AGE || at >= expires) return;
    const payload = verify("visitor", readCookie(request, VISITOR), /^[a-f0-9]{32}\.\d{1,11}$/u);
    if (!payload || payload.split(".")[1] !== start) return;
    const key = mac("grant", payload);
    const grant = grants.get(key);
    if (!grant || grant.expires !== expires || at >= grant.idle) return;
    return { key, expires };
  }
  function revoke(request: Request) {
    for (const value of cookieValues(request, VISITOR)) {
      const payload = verify("visitor", value, /^[a-f0-9]{32}\.\d{1,11}$/u);
      if (payload) remove(mac("grant", payload));
    }
  }

  app.all(VISITOR_CONSENT_PATH, (c) => {
    noteGatewayRoute(c);
    const request = c.req.raw;
    const header = request.headers.get(GATE);
    const url = new URL(c.req.url);
    if (
      !origin ||
      !settings ||
      c.req.method !== "POST" ||
      url.host !== origin.host ||
      url.pathname !== VISITOR_CONSENT_PATH ||
      url.search !== "" ||
      request.headers.get("Origin") !== origin.origin ||
      request.headers.get("Sec-Fetch-Site") !== "same-origin" ||
      !header ||
      !/^[a-f0-9]{64}$/u.test(header) ||
      !matches(header, settings.gate)
    )
      return c.json({ state: "unknown" }, 404, PRIVATE);

    const action = request.headers.get("X-OD-Consent-Action");
    if (action === "withdraw" || action === "logout" || action === "switch") {
      revoke(request);
      writeCookie(c, PREFERENCE, "", 0);
      writeCookie(c, VISITOR, "", 0);
      return c.json({ state: "unknown" }, 200, PRIVATE);
    }
    if (action !== "accept" && action !== "bootstrap")
      return c.json({ state: "unknown" }, 400, PRIVATE);
    if (request.headers.get("DNT") === "1" || request.headers.get("Sec-GPC") === "1")
      return c.json({ state: "unknown" }, 200, PRIVATE);
    const at = now();
    const active = visitor(request, at);
    if (active) {
      authorize(active.key, active.expires, at);
      return c.json({ state: "active" }, 200, PRIVATE);
    }
    if (action !== "accept") return c.json({ state: "unknown" }, 200, PRIVATE);
    revoke(request);
    if (grants.size >= MAX_GRANTS) return c.json({ state: "unknown" }, 503, PRIVATE);
    const payload = `${randomBytes(16).toString("hex")}.${at}`;
    const expires = at + COOKIE_AGE;
    authorize(mac("grant", payload), expires, at);
    // Policy version, visitor choice, association choice, effective time, expiry. No identifier.
    writeCookie(c, PREFERENCE, sign("preference", `1.1.0.${at}.${expires}`), COOKIE_AGE);
    writeCookie(c, VISITOR, sign("visitor", payload), COOKIE_AGE);
    return c.json({ state: "active" }, 200, PRIVATE);
  });
}
