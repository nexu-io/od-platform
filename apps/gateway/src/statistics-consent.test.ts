import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { fetchWithHost } from "./fetch-with-host.ts";
import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  STATISTICS_CONSENT_COOKIE,
  STATISTICS_CONSENT_ORIGIN,
  STATISTICS_CONSENT_PATH,
  type StatisticsConsentStatus,
} from "../../../registry/statistics-consent.ts";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { createGateway } from "./app.ts";
import type { createTestFeatureDecision } from "./feature-decision.ts";
import { motionSessionIdentity } from "./motion-session.ts";
import {
  createStatisticsConsent,
  type ConsentRecord,
  type StatisticsConsentStore,
} from "./statistics-consent.ts";
import { consentKeys, choiceLifetimeMs, consentLifetimeMs } from "./statistics-consent-keys.ts";

const url = STATISTICS_CONSENT_ORIGIN + STATISTICS_CONSENT_PATH;
const registry = {
  products: [{ name: MOTION_PRODUCT, serviceUrl: "http://session.invalid" }],
  sharedSessionCookies: { [MOTION_PRODUCT]: "om_session", other: "other_session" },
  isolatedSessionCookiePrefixes: { game: "isolated_" },
};

function secret() {
  return randomBytes(32).toString("base64url");
}

function setup() {
  let time = Date.now();
  let admission = true;
  let broken = false;
  const rows = new Map<string, ConsentRecord>();
  const read = vi.fn<StatisticsConsentStore["read"]>(async (key) => {
    if (broken) throw new Error("Unavailable");
    return rows.get(key);
  });
  const store: StatisticsConsentStore = {
    read,
    async compareAndSet(key, expected, value, signal) {
      signal.throwIfAborted();
      if (broken) throw new Error("Unavailable");
      if (rows.get(key)?.revision !== expected) return false;
      rows.set(key, value);
      return true;
    },
  };
  const upstream = vi.fn<(request: Request) => Promise<Response>>(async (request: Request) => {
    const cookie = request.headers.get("cookie");
    if (cookie === "om_session=expired") return new Response(null, { status: 401 });
    const id =
      cookie === "om_session=fixture-a"
        ? "fixture-a"
        : cookie === "om_session=fixture-b"
          ? "fixture-b"
          : "unapproved";
    return Response.json({
      authenticated: true,
      authMode: "oidc",
      authMethod: "session_cookie",
      user: { id: `local-${id}`, appUserId: id },
    });
  });
  const config = { active: "1", lookup: secret(), signing: { "1": secret(), "2": secret() } };
  const make = (active = "1", country?: string, offset = 0) => {
    const verify = motionSessionIdentity(registry, upstream);
    return createStatisticsConsent({
      keys: consentKeys({ ...config, active }),
      store,
      admit: async () => admission,
      session: (request) => verify(request, true),
      approvedAccounts: new Set(["fixture-a", "fixture-b"]),
      internalAccounts: new Set(["fixture-a"]),
      ...(country && { trustedCountry: () => country }),
      now: () => time + offset,
    });
  };
  const a = make();
  const b = make("2");
  const gateway = (authority: typeof a, deployment = "test") =>
    createGateway({ registry, deployment, statisticsConsent: authority });
  return {
    a,
    b,
    gateway,
    make,
    read,
    rows,
    upstream,
    advance(ms: number) {
      time += ms;
    },
    breakRead() {
      broken = true;
    },
    unadmit() {
      admission = false;
    },
  };
}

function browserRequest(cookie?: string, headers: Record<string, string> = {}) {
  return new Request(STATISTICS_CONSENT_ORIGIN + "/motion/explore", {
    headers: { ...(cookie && { Cookie: cookie }), ...headers },
  });
}

function choose(
  cookie?: string,
  revision?: string,
  action = "grant",
  headers: Record<string, string> = {},
) {
  return new Request(url, {
    method: revision ? "POST" : "GET",
    headers: {
      "Sec-Fetch-Site": "same-origin",
      Origin: STATISTICS_CONSENT_ORIGIN,
      ...(cookie && { Cookie: cookie }),
      ...(revision && { "x-od-statistics-revision": revision, "x-od-statistics-choice": action }),
      ...headers,
    },
  });
}

async function state(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  return (await response.json()) as StatisticsConsentStatus;
}

function responseCookie(response: Response) {
  const header = response.headers.get("set-cookie");
  expect(header).toContain("Path=/; Secure; HttpOnly; SameSite=Lax");
  expect(header).not.toContain("Domain=");
  return header!.split(";", 1)[0]!;
}

it("uses a distinct, shared rotating signing ring; never admits an unconsented visitor", async () => {
  const { a, b, gateway, rows, upstream, advance, make } = setup();
  const left = gateway(a);
  const right = gateway(b);
  expect(await a.audience(browserRequest())).toBeUndefined();
  const pending = await left.request(choose());
  const visitor = responseCookie(pending);
  const initial = await state(pending);
  expect(initial.granted).toBe(false);
  expect(rows.size).toBe(0);
  expect(await b.audience(browserRequest(visitor))).toBeUndefined();
  const accepted = await right.request(choose(visitor, initial.revision));
  expect(accepted.status).toBe(204);
  const signed = responseCookie(accepted);
  const identity = await a.audience(browserRequest(signed));
  expect(identity?.subject.kind).toBe("visitor");
  expect(await b.audience(browserRequest(signed))).toEqual(identity);
  expect(await make("2", undefined, -100).audience(browserRequest(signed))).toEqual(identity);
  expect(upstream).not.toHaveBeenCalled();
  expect([...rows.keys()]).not.toContain(identity?.subject.id);
  expect((await state(await left.request(choose(signed)))).granted).toBe(true);
  advance(1_000);
  const fresh = await state(await b.choice(choose(signed)));
  const renewed = responseCookie(await b.choice(choose(signed, fresh.revision)));
  advance(consentLifetimeMs - 1_000);
  expect(await b.audience(browserRequest(renewed))).toBeUndefined();
  const replacement = await b.choice(choose(renewed));
  expect((await state(replacement)).granted).toBe(false);
  const rotated = responseCookie(replacement);
  expect(rotated).not.toBe(renewed);
  expect(await a.audience(browserRequest(rotated))).toBeUndefined();
});

it("does not associate visitor, authenticated account, switched account, or invalid session", async () => {
  const { a, b, rows, upstream, make } = setup();
  const pending = await a.choice(choose());
  const anon = responseCookie(pending);
  const initial = await state(pending);
  const visitor = responseCookie(await b.choice(choose(anon, initial.revision)));
  const first = "om_session=fixture-a";
  const second = "om_session=fixture-b";
  const firstChoice = await state(await a.choice(choose(first)));
  expect(await a.audience(browserRequest(first + "; " + visitor))).toBeUndefined();
  expect((await b.choice(choose(second, firstChoice.revision))).status).toBe(409);
  expect((await b.choice(choose(first, firstChoice.revision))).status).toBe(204);
  const expected = {
    statisticsConsent: true,
    subject: { kind: "account", id: "fixture-a" },
    internal: true,
  };
  expect(await a.audience(browserRequest(first))).toEqual(expected);
  expect(
    await b.audience(
      browserRequest(first + "; " + visitor, { "X-Account-Id": "fixture-b", "CF-IPCountry": "CN" }),
    ),
  ).toEqual(expected);
  expect(await make("1", "US").audience(browserRequest(first))).toEqual({
    ...expected,
    country: "US",
  });
  expect(await a.audience(browserRequest(second + "; " + visitor))).toBeUndefined();
  expect(await b.audience(browserRequest("om_session=expired; " + visitor))).toBeUndefined();
  upstream.mockResolvedValueOnce(
    Response.json({
      authenticated: true,
      authMode: "oidc",
      authMethod: "session_cookie",
      user: { id: "fixture-a" },
    }),
  );
  expect(await b.audience(browserRequest(first + "; " + visitor))).toBeUndefined();
  expect(await b.audience(browserRequest("om_session=other; " + visitor))).toBeUndefined();
  expect(await b.audience(browserRequest(visitor + "; isolated_session=other"))).toBeUndefined();
  expect(await b.audience(browserRequest(visitor + "; other_session=other"))).toBeUndefined();
  expect(await b.audience(browserRequest(visitor))).toMatchObject({ subject: { kind: "visitor" } });
  expect(await a.audience(browserRequest())).toBeUndefined();
  expect(rows.size).toBe(2);
  const forwarded = upstream.mock.calls.at(-1)![0];
  expect([...forwarded.headers.keys()].toSorted()).toEqual(["accept", "cookie", "host"]);
});

it("strongly observes successful revoke and rejects stale, expired or concurrent choices", async () => {
  const { a, b, rows, advance } = setup();
  const session = "om_session=fixture-a";
  const initial = await state(await a.choice(choose(session)));
  expect((await a.choice(choose(session, initial.revision))).status).toBe(204);
  const old = await state(await a.choice(choose(session)));
  expect((await b.choice(choose(session, old.revision, "revoke"))).status).toBe(204);
  expect(await a.audience(browserRequest(session))).toBeUndefined();
  expect(await b.audience(browserRequest(session))).toBeUndefined();
  expect((await a.choice(choose(session, old.revision))).status).toBe(409);
  const fresh = await state(await b.choice(choose(session)));
  const competing = await Promise.all([
    a.choice(choose(session, fresh.revision)),
    b.choice(choose(session, fresh.revision)),
  ]);
  expect(competing.map((response) => response.status).toSorted()).toEqual([204, 409]);
  advance(consentLifetimeMs + 1);
  expect(await a.audience(browserRequest(session))).toBeUndefined();
  const expired = await state(await a.choice(choose(session)));
  expect(expired.granted).toBe(false);
  advance(choiceLifetimeMs);
  expect((await b.choice(choose(session, expired.revision))).status).toBe(409);
  rows.clear();
  expect((await a.choice(choose(session, initial.revision))).status).toBe(409);
});

it("requires admitted Test, authenticated session, explicit write, same origin and no privacy signals", async () => {
  const { a, b, gateway, read, unadmit, breakRead } = setup();
  const first = "om_session=fixture-a";
  const initial = await state(await a.choice(choose(first)));
  expect(
    (
      await b.choice(
        choose(first, initial.revision, "grant", { Origin: "https://elsewhere.invalid" }),
      )
    ).status,
  ).toBe(404);
  expect(
    (await b.choice(choose(first, initial.revision, "grant", { "Sec-GPC": "1" }))).status,
  ).toBe(403);
  expect((await b.choice(choose(first, initial.revision))).status).toBe(204);
  const previous = read.mock.calls.length;
  for (const headers of [{ DNT: "1" }, { "Sec-GPC": "1" }, { DNT: "1, 0" }])
    expect(await a.audience(browserRequest(first, headers))).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(previous);
  expect(
    await b.audience(
      browserRequest(`${STATISTICS_CONSENT_COOKIE}=forged`, {
        "x-od-statistics-choice": "grant",
        "x-account-id": "fixture-a",
      }),
    ),
  ).toBeUndefined();
  expect(
    await b.audience(browserRequest("om_session=fixture-a; om_session=fixture-b")),
  ).toBeUndefined();
  expect(
    await b.audience(browserRequest(first, { Authorization: "Bearer fixture" })),
  ).toBeUndefined();
  expect((await gateway(a, "prod").request(choose(first))).status).toBe(404);
  expect(
    (await createGateway({ registry, deployment: "test" }).request(choose(first))).status,
  ).toBe(404);
  breakRead();
  expect(await a.audience(browserRequest(first))).toBeUndefined();
  expect((await b.choice(choose(first))).status).toBe(503);
  unadmit();
  expect((await a.choice(choose())).status).toBe(404);
  expect(await a.audience(browserRequest(first))).toBeUndefined();
});

it("does not let late reads restore admission after the bounded deadline", async () => {
  const { a, read, rows } = setup();
  const session = "om_session=fixture-a";
  const initial = await state(await a.choice(choose(session)));
  expect((await a.choice(choose(session, initial.revision))).status).toBe(204);
  const record = [...rows.values()][0];
  const late = Promise.withResolvers<ConsentRecord | undefined>();
  read.mockReturnValueOnce(late.promise);
  const result = await a.audience(browserRequest(session));
  expect(result).toBeUndefined();
  late.resolve(record);
});

it("accepts a bodyless POST through the production Node request listener and protects reserved cookies upstream", async () => {
  const { a } = setup();
  const upstream = vi.fn<(request: Request) => Promise<Response>>(
    async () =>
      new Response("ok", {
        headers: { "Set-Cookie": STATISTICS_CONSENT_COOKIE + "=fixture; Path=/" },
      }),
  );
  const gateway = createGateway({
    deployment: "test",
    registry,
    statisticsConsent: a,
    fetch: upstream,
  });
  const server = createServer(
    getRequestListener(gateway.fetch, { overrideGlobalObjects: false }),
  ).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const send = (request: Request) => {
      const target = new URL(request.url);
      const headers = new Headers(request.headers);
      headers.set("Host", target.host);
      return fetchWithHost(
        new Request(
          `http://127.0.0.1:${(server.address() as AddressInfo).port}${target.pathname}`,
          { method: request.method, headers },
        ),
      );
    };
    const pending = await send(choose());
    const visitor = responseCookie(pending);
    const initial = await state(pending);
    const accepted = await send(choose(visitor, initial.revision));
    expect(accepted.status).toBe(204);
    const signed = responseCookie(accepted);
    expect(await a.audience(browserRequest(signed))).toBeDefined();
    const response = await send(
      new Request(STATISTICS_CONSENT_ORIGIN + "/auth/me", {
        headers: {
          Cookie: signed + "; CF_Authorization=fixture",
          "cf-access-authenticated-user-email": "fixture",
          "cf-access-jwt-assertion": "fixture",
          "x-od-statistics-revision": initial.revision,
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    const forwarded = upstream.mock.calls[0]![0];
    expect(forwarded.headers.get("cookie")).toBeNull();
    expect(forwarded.headers.get("cf-access-jwt-assertion")).toBeNull();
    expect(forwarded.headers.get("cf-access-authenticated-user-email")).toBeNull();
    expect(forwarded.headers.get("x-od-statistics-revision")).toBeNull();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("rechecks the shared consent record for each bulk feature evaluation, not client context", async () => {
  const { a, b, read } = setup();
  const evaluate = vi
    .fn<ReturnType<typeof createTestFeatureDecision>["evaluate"]>()
    .mockResolvedValue({ value: true, reason: "STATIC" });
  const app = createGateway({
    registry,
    deployment: "test",
    statisticsConsent: b,
    testFeature: Object.assign(async () => ({ value: false, reason: "DISABLED" as const }), {
      evaluate,
      revision: () => "fixture",
    }),
  });
  const cookie = "om_session=fixture-a";
  const request = (etag?: string) =>
    new Request(STATISTICS_CONSENT_ORIGIN + "/ofrep/v1/evaluate/flags", {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        ...(etag && { "If-None-Match": etag }),
      },
      body: JSON.stringify({
        context: { product: "motion", targetingKey: "fixture-b", statisticsConsent: true },
      }),
    });
  const status = await a.choice(choose(cookie));
  const { revision } = (await status.json()) as StatisticsConsentStatus;
  expect((await a.choice(choose(cookie, revision))).status).toBe(204);
  const enabled = await app.request(request());
  expect(await enabled.json()).toMatchObject({ flags: [{ value: true }] });
  expect(evaluate).toHaveBeenLastCalledWith({ accountId: "fixture-a", organizations: [] });
  const etag = enabled.headers.get("etag")!;
  const reads = read.mock.calls.length;
  expect((await app.request(request(etag))).status).toBe(304);
  expect(read.mock.calls.length).toBe(reads + 1);
  const next = await a.choice(choose(cookie));
  const fresh = (await next.json()) as StatisticsConsentStatus;
  expect((await a.choice(choose(cookie, fresh.revision, "revoke"))).status).toBe(204);
  const revoked = await app.request(request(etag));
  expect(revoked.status).toBe(200);
  expect(await revoked.json()).toMatchObject({ flags: [{ value: false }] });
  expect(evaluate).toHaveBeenCalledTimes(2);
});
