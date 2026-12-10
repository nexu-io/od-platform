import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VISITOR_CONSENT_PATH } from "../../../registry/visitor-consent.ts";
import { createGateway } from "./app.ts";
import { registerVisitorConsent } from "./visitor-consent.ts";

const origin = "https://apps-test.powerformer.net";
const gate = randomBytes(32).toString("hex");
const registry = { products: [{ name: "motion", serviceUrl: "http://motion.internal" }] };
const settings = { origin, gate };
const headers = {
  Origin: origin,
  "Sec-Fetch-Site": "same-origin",
  "X-OD-Synthetic-Consent": gate,
};
const cookiePairs = (response: Response) =>
  response.headers.getSetCookie().map((cookie) => cookie.split(";", 1)[0] ?? "");
const cookieHeader = (response: Response) => cookiePairs(response).join("; ");

function setup(clock = Date.now) {
  const app = new Hono();
  registerVisitorConsent(app, "test", settings, clock);
  return (action: string, cookie = "", extra: Record<string, string> = {}) =>
    app.request(origin + VISITOR_CONSENT_PATH, {
      method: "POST",
      headers: { ...headers, "X-OD-Consent-Action": action, Cookie: cookie, ...extra },
    });
}

async function state(response: Response, expected: "active" | "unknown", cookies = 0) {
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ state: expected });
  expect(response.headers.getSetCookie()).toHaveLength(cookies);
}

afterEach(() => vi.useRealTimers());

describe("synthetic visitor consent", () => {
  it("requires affirmative choice and issues a private fixed-age pair only once", async () => {
    const send = setup();
    await state(await send("bootstrap"), "unknown");
    const accepted = await send("accept");
    await state(accepted, "active", 2);
    const cookies = accepted.headers.getSetCookie();
    for (const cookie of cookies) {
      expect(cookie).toContain("Max-Age=2592000; Secure; HttpOnly; SameSite=Lax; Path=/");
      expect(cookie).not.toMatch(/domain=/iu);
    }
    expect(cookiePairs(accepted)[1]).toMatch(/^__Host-od-vid=[a-f0-9]{32}\.\d+\.[a-f0-9]{64}$/u);
    const saved = cookieHeader(accepted);
    await state(await send("bootstrap", saved), "active");
    await state(await send("accept", saved), "active");
    expect(cookieHeader(await send("accept"))).not.toBe(saved);
  });

  it.each(["withdraw", "logout", "switch"])(
    "invalidates on %s without replay or renewal",
    async (action) => {
      const send = setup();
      const saved = cookieHeader(await send("accept"));
      const cleared = await send(action, saved);
      expect(cleared.status).toBe(200);
      await state(cleared, "unknown", 2);
      expect(cleared.headers.getSetCookie().every((cookie) => cookie.includes("Max-Age=0;"))).toBe(
        true,
      );
      await state(await send("bootstrap", saved), "unknown");
      const renewed = await send("accept", saved);
      await state(renewed, "active", 2);
      expect(cookieHeader(renewed)).not.toBe(saved);
      await state(await send("bootstrap", saved), "unknown");
    },
  );

  it("fails closed for missing, tampered or conflicting state and on restart", async () => {
    const send = setup();
    const accepted = await send("accept");
    expect(accepted.status).toBe(200);
    const [preference = "", visitor = ""] = cookiePairs(accepted);
    const saved = cookieHeader(accepted);
    for (const cookie of [
      preference,
      visitor,
      saved + "; " + preference,
      saved + "; " + visitor,
      saved.replace(/.$/u, (last) => (last === "a" ? "b" : "a")),
      "__Host-od-consent=off; " + visitor,
    ]) {
      await state(await send("bootstrap", cookie), "unknown");
    }
    await state(await setup()("bootstrap", saved), "unknown");
    await state(await send("withdraw", saved + "; " + visitor), "unknown", 2);
    await state(await send("bootstrap", saved), "unknown");
  });

  it("expires the grant after seven idle days and never extends the original 30-day window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
    const send = setup();
    const day = 86_400_000;
    const saved = cookieHeader(await send("accept"));
    vi.advanceTimersByTime(day * 7);
    await state(await send("bootstrap", saved), "unknown");
    const reaccepted = await send("accept", saved);
    expect(reaccepted.status).toBe(200);
    const renewed = cookieHeader(reaccepted);
    for (let index = 0; index < 5; index++) {
      vi.advanceTimersByTime(day * 6 - 1000);
      await state(await send("bootstrap", renewed), "active");
    }
    vi.advanceTimersByTime(5000);
    await state(await send("bootstrap", renewed), "unknown");
  });

  it.each([
    ["Origin", "https://preview.open-design.ai"],
    ["Sec-Fetch-Site", "same-site"],
    ["X-OD-Synthetic-Consent", ""],
  ])("rejects invalid %s", async (name, value) => {
    const response = await setup()("accept", "", { [name]: value });
    expect(response.status).toBe(404);
    await state(response, "unknown");
  });

  it.each(["DNT", "Sec-GPC"])("honors %s ahead of consent checks", async (name) => {
    const send = setup();
    const refused = await send("accept", "", { [name]: "1" });
    expect(refused.status).toBe(200);
    await state(refused, "unknown");
    const saved = cookieHeader(await send("accept"));
    await state(await send("bootstrap", saved, { [name]: "1" }), "unknown");
    await state(await send("withdraw", saved, { [name]: "1" }), "unknown", 2);
    await state(await send("bootstrap", saved), "unknown");
  });

  it("rejects unsupported actions and query variants", async () => {
    const invalid = await setup()("unexpected");
    expect(invalid.status).toBe(400);
    await state(invalid, "unknown");
    const app = createGateway({ registry, deployment: "test", visitorConsent: settings });
    const query = await app.request(origin + VISITOR_CONSENT_PATH + "?unexpected=1", {
      method: "POST",
      headers: { ...headers, "X-OD-Consent-Action": "accept" },
    });
    expect(query.status).toBe(404);
    await state(query, "unknown");
  });

  it("allows only explicit localhost settings in the local deployment", async () => {
    const local = "http://localhost:18794";
    const app = createGateway({
      registry,
      deployment: "local",
      visitorConsent: { origin: local, gate },
    });
    const response = await app.request(local + VISITOR_CONSENT_PATH, {
      method: "POST",
      headers: { ...headers, Origin: local, "X-OD-Consent-Action": "accept" },
    });
    expect(response.status).toBe(200);
    await state(response, "active", 2);
    const wrongHost = await app.request(origin + VISITOR_CONSENT_PATH, {
      method: "POST",
      headers: { ...headers, "X-OD-Consent-Action": "accept" },
    });
    expect(wrongHost.status).toBe(404);
    await state(wrongHost, "unknown");
  });

  it("rejects issuance at capacity without evicting active grants", async () => {
    vi.useFakeTimers();
    const send = setup();
    const first = cookieHeader(await send("accept"));
    for (let index = 1; index < 1000; index++) await send("accept");
    const full = await send("accept");
    expect(full.status).toBe(503);
    await state(full, "unknown");
    await state(await send("bootstrap", first), "active");
    await state(await send("withdraw", first), "unknown", 2);
    await state(await send("accept"), "active", 2);
  });

  it("isolates deployment, host and methods and strips statistics cookies from product traffic", async () => {
    const upstream = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
      expect(request.headers.get("Cookie")).toBe("session=existing");
      expect(request.headers.has("X-OD-Synthetic-Consent")).toBe(false);
      return new Response("ok", { headers: { "Set-Cookie": "__Host-od-vid=upstream; Path=/" } });
    });
    const request = { method: "POST", headers: { ...headers, "X-OD-Consent-Action": "accept" } };
    for (const deployment of ["prod", "gr-a", ""]) {
      const disabled = createGateway({ registry, deployment, visitorConsent: settings });
      await state(await disabled.request(origin + VISITOR_CONSENT_PATH, request), "unknown");
    }
    const app = createGateway({
      registry,
      deployment: "test",
      visitorConsent: settings,
      fetch: upstream,
    });
    await state(
      await app.request("https://other.example" + VISITOR_CONSENT_PATH, request),
      "unknown",
    );
    await state(await app.request(origin + VISITOR_CONSENT_PATH, { headers }), "unknown");
    const accepted = await app.request(origin + VISITOR_CONSENT_PATH, request);
    const saved = cookieHeader(accepted);
    const forwarded = await app.request(origin + "/api/motion/test", {
      headers: { ...headers, Cookie: saved + "; session=existing" },
    });
    expect(forwarded.status).toBe(200);
    expect(forwarded.headers.getSetCookie()).toHaveLength(0);
    expect(upstream).toHaveBeenCalledOnce();
    const missing = await app.request(origin + "/missing", { headers });
    expect(missing.status).toBe(404);
    expect(missing.headers.getSetCookie()).toHaveLength(0);
  });
});
