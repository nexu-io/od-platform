import { expect, it, vi } from "vitest";
import { createGateway } from "./app.ts";

const origin = "https://shell.example.test";
const motion = "http://motion.internal";
const game = "http://game.internal";
const returnPath = "/auth/callback?code=fixture-code&state=fixture-state";
const paymentPath = "/auth/upgrade-handoff?targetPath=%2Fpricing&od_entry_id=fixture-entry";
const authorizationPath = "/oauth/authorize?state=fixture-state";
const loginPath = "/auth/login?returnTo=%2Foauth%2Fauthorize";
const pricing = "https://billing.example.test/pricing?od_entry_id=fixture-entry";
const sessionCookie = "om_session=fixture; Path=/; Secure; HttpOnly";
const clearedCookie = "om_session=; Path=/; Max-Age=0; Secure; HttpOnly";
const cookies = "om_session=fixture; og_session=fixture";

it("keeps Motion's handoff, callback and logout on the same service across Game enable and disable", async () => {
  const fetch = vi.fn<(request: Request) => Promise<Response>>(async (request) => {
    const url = new URL(request.url);
    const headers = new Headers({ "Cache-Control": "no-store" });
    if (url.pathname === "/auth/upgrade-handoff") headers.set("Location", pricing);
    if (url.pathname === "/oauth/authorize") headers.set("Location", loginPath);
    if (url.pathname === "/auth/callback") {
      headers.set("Location", authorizationPath);
      headers.set("Set-Cookie", sessionCookie);
    }
    if (url.pathname === "/auth/logout") headers.set("Set-Cookie", clearedCookie);
    if (headers.has("Location")) return new Response(null, { status: 302, headers });
    return Response.json({ owner: url.origin, path: url.pathname }, { headers });
  });
  const gateway = (enabled: boolean) =>
    createGateway({
      registry: {
        products: [
          { name: "motion", serviceUrl: motion },
          { name: "game", ...(enabled && { serviceUrl: game }) },
        ],
        sharedSessionCookies: { motion: "om_session", game: "og_session" },
      },
      fetch,
      shellDir: "unused",
    });

  const body = new URLSearchParams({ grant_type: "authorization_code", code: "fixture-code" });
  const samples = [
    { path: paymentPath, method: "GET", location: pricing },
    { path: authorizationPath, method: "GET", location: loginPath },
    { path: returnPath, method: "GET", location: authorizationPath, cookie: sessionCookie },
    { path: "/motion-api/account/summary?refresh=true", method: "GET" },
    { path: "/oauth/token", method: "POST", body: body.toString() },
    { path: "/mcp", method: "POST", body: "fixture-request" },
    { path: "/auth/logout", method: "POST", cookie: clearedCookie },
  ];

  for (const enabled of [false, true, false]) {
    const app = gateway(enabled);
    const registry = await app.request(origin + "/__od/registry");
    expect(await registry.json()).toMatchObject({
      products: enabled ? [{ name: "motion" }, { name: "game" }] : [{ name: "motion" }],
    });

    for (const sample of samples) {
      const response = await app.request(origin + sample.path, {
        method: sample.method,
        ...(sample.body !== undefined && { body: sample.body }),
        headers: {
          Cookie: cookies,
          ...(sample.location && { Accept: "text/html", "Sec-Fetch-Dest": "document" }),
        },
      });
      expect(response.status).toBe(sample.location ? 302 : 200);
      expect(response.headers.get("Location")).toBe(sample.location ?? null);
      expect(response.headers.get("Set-Cookie")).toBe(sample.cookie ?? null);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.text()).toBe(
        sample.location
          ? ""
          : JSON.stringify({ owner: motion, path: new URL(sample.path, origin).pathname }),
      );
      const request = fetch.mock.lastCall![0];
      expect(request.url).toBe(motion + sample.path);
      expect(request.method).toBe(sample.method);
      expect(await request.text()).toBe(sample.body ?? "");
      expect(request.headers.get("x-forwarded-host")).toBe(new URL(origin).host);
      expect(request.headers.get("Cookie")?.trim()).toBe("om_session=fixture");
      expect(request.headers.get("Host")).toBe(
        sample.path === "/mcp" ? new URL(origin).host : null,
      );
    }

    const beforeGame = fetch.mock.calls.length;
    const response = await app.request(origin + "/api/game/account/summary", {
      headers: { Cookie: cookies },
    });
    expect(response.status).toBe(enabled ? 200 : 404);
    expect(await response.json()).toEqual(
      enabled
        ? { owner: game, path: "/api/game/account/summary" }
        : { error: "product_disabled", product: "game" },
    );
    const gameRequests = fetch.mock.calls.slice(beforeGame).map(([request]) => ({
      url: request.url,
      cookie: request.headers.get("Cookie")?.trim(),
    }));
    expect(gameRequests).toEqual(
      enabled ? [{ url: game + "/api/game/account/summary", cookie: "og_session=fixture" }] : [],
    );
  }
  expect(fetch).toHaveBeenCalledTimes(samples.length * 3 + 1);
});
