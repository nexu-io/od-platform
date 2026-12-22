import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  productionFixture,
  studioEnvironment,
  studioSite,
  studioProof,
} from "../../../scripts/lib/production-site-fixture.ts";
import { readProductionSite } from "./env.ts";
import { siteMount } from "./production-route.ts";

vi.hoisted(() => vi.stubEnv("OD_STUDIO_GATEWAY", "1"));

const key = randomBytes(32);

beforeEach(() => {
  for (const [name, value] of Object.entries(studioEnvironment(key))) vi.stubEnv(name, value);
});
afterEach(() => vi.unstubAllEnvs());

it("binds the dedicated gateway to the production Game service without mounts", () => {
  const site = readProductionSite()!;
  expect(siteMount(site).gameService).toBe("http://opengame-api.opengame.svc.cluster.local");
  expect(site).toMatchObject({ forward: true, motion: false, game: false });
  expect(site.studio?.publicOrigin).toBe(studioSite.publicOrigin);
  expect(site.studio?.origin).toBe(studioSite.origin);
});

it.each([
  ["OD_STUDIO_SAME_SITE_ENABLED", undefined],
  ["OD_STUDIO_SAME_SITE_ENABLED", "0"],
  ["OD_STUDIO_SAME_SITE_ENABLED", "true"],
  ["OD_STUDIO_SAME_SITE_SIGNING_KEY", undefined],
  ["OD_STUDIO_SAME_SITE_SIGNING_KEY", "invalid"],
  ["OD_STUDIO_ROUTER_SIGNING_KEY", "present"],
  ["OD_STUDIO_SITE", "0"],
  ["OD_DEPLOYMENT_ENV", "test"],
  ["OD_PROD_FULL_SITE", "0"],
  ["OD_ACCOUNT_ROLLOUT", "1"],
  ["OD_PROD_GAME_MOUNT", "1"],
  ["OD_PROD_MOTION_MOUNT", "1"],
  ["OD_PROD_PROXY_CHAIN", "127.0.0.1/32;192.0.2.0/24"],
  ["OD_PROD_APP_DELIVERY", "1"],
  ["OD_POINTER_DDB_TABLE", "test"],
  ["OD_TEST_SITE_HOST", "test.invalid"],
  ["OD_PR_PREVIEW_CONFIG", "/preview"],
] as const)("refuses a missing or mixed setting %s=%s", (name, value) => {
  vi.stubEnv(name, value);
  expect(readProductionSite).toThrow(
    /OD_STUDIO_|production Studio|OD_ACCOUNT_ROLLOUT|Production routing/u,
  );
});

it.each([
  { publicOrigin: "https://open-design.powerformer.net" },
  { origin: "https://studio-origin.example" },
  { proxyChain: "127.0.0.1/32" },
  { proxyChain: studioSite.proxyChain + ";192.0.2.0/24" },
])("rejects an unexpected Studio origin or trusted hop count %j", (change) => {
  const site = { ...studioSite, ...change };
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify(site));
  vi.stubEnv("OD_PROD_PROXY_CHAIN", site.proxyChain);
  expect(readProductionSite).toThrow(/OD_STUDIO_SITE|production Studio/u);
});

it("rejects direct connections even with valid Router proof and forged proxy headers", async () => {
  const proxyChain = "192.0.2.0/24;172.64.0.0/13";
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...studioSite, proxyChain }));
  using site = await productionFixture(
    { forward: true, motion: false, game: false },
    undefined,
    undefined,
    proxyChain,
  );
  const reached = vi.fn<() => void>();
  site.upstreamServer.on("request", reached);
  const target = "/studio/auth/logout";
  const headers = {
    host: new URL(studioSite.origin).host,
    ...studioProof(key, target, "POST", "203.0.113.32"),
  };
  expect((await site.read(target, headers, "POST")).status).toBe(403);
  expect(reached).not.toHaveBeenCalled();
});

const flags = { forward: true, motion: false, game: false };
const visitor = "203.0.113.32";
function signed(target: string, age = 0) {
  return {
    host: new URL(studioSite.origin).host,
    ...studioProof(key, target, "GET", visitor, age),
  };
}

it("keeps a future-dated nonce until the last valid second", async () => {
  using site = await productionFixture(flags, undefined, undefined, studioSite.proxyChain);
  const target = "/studio/";
  const now = Date.now();
  using clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const proof = signed(target, -60);
  expect((await site.read(target, signed(target, -61))).status).toBe(403);
  expect((await site.read(target, proof)).status).toBe(200);
  clock.mockReturnValue(now + 120_000);
  expect((await site.read(target, signed(target, 60))).status).toBe(200);
  expect((await site.read(target, proof)).status).toBe(403);
});

it("trusts only the signed visitor after verifying the socket and rightmost edge", async () => {
  using warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const seen: unknown[] = [];
  using site = await productionFixture(
    flags,
    undefined,
    (req, res) => {
      seen.push([
        req.headers["x-forwarded-for"],
        req.headers["x-real-ip"],
        req.headers["cf-connecting-ip"],
      ]);
      res.end();
    },
    studioSite.proxyChain,
  );
  const target = "/studio/";
  const other = "192.0.2.18";
  const edge = "172.64.32.10";
  for (const [chain, report] of [
    [other + ", " + edge, other],
    [visitor + ", " + edge, undefined],
    [edge, visitor],
    [other + ", " + visitor + ", " + edge, visitor],
    ["malformed, " + edge, "malformed"],
    ["::, " + edge, "::"],
  ] as const) {
    const proof: Record<string, string> = { ...signed(target), "x-forwarded-for": chain };
    if (report === undefined) delete proof["cf-connecting-ip"];
    else proof["cf-connecting-ip"] = report;
    const before = seen.length;
    for (const invalid of [
      { ...proof, "x-od-studio-signature": "invalid" },
      { ...proof, "x-od-studio-client-ip": other },
    ])
      expect((await site.read(target, invalid)).status).toBe(403);
    expect(seen).toHaveLength(before);
    warnings.mockClear();
    expect((await site.read(target, proof)).status).toBe(200);
    expect(seen).toHaveLength(before + 1);
    expect(seen.at(-1)).toEqual([visitor, visitor, undefined]);
    const xffMatches = chain.split(", ").at(-2) === visitor;
    const cfMatches = report === visitor;
    expect(warnings.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
      xffMatches && cfMatches
        ? []
        : [
            {
              event: "studio_client_ip_mismatch",
              xff_matches: xffMatches,
              cf_matches: cfMatches,
            },
          ],
    );
  }
});

it.each([
  ["/studio/motion", 200, 2],
  ["/studio/auth", 502, 1],
  ["/studio/auth/callback?code=fixture", 502, 1],
  ["/studio/%61uth/callback", 502, 1],
  ["/studio/au%74h%2Fcallback", 502, 1],
  ["/studio/cloud-api/projects", 502, 1],
] as const)("limits reused-socket navigation attempts on %s", async (target, status, count) => {
  const sockets: unknown[] = [];
  using site = await productionFixture(
    flags,
    undefined,
    (req, res) => {
      sockets.push(req.socket);
      if (sockets.length === 2) req.socket.destroy();
      else res.end("ok");
    },
    studioSite.proxyChain,
  );
  const read = (url: string) =>
    site.read(url, {
      ...signed(url),
      "sec-fetch-dest": "document",
      "sec-fetch-mode": "navigate",
    });
  expect((await read("/studio/")).status).toBe(200);
  const reply = await read(target);
  expect(sockets[1]).toBe(sockets[0]);
  expect(reply.status).toBe(status);
  expect(sockets).toHaveLength(count + 1);
});

it("preserves error bytes and status while disabling caching", async () => {
  const target = "/studio/auth/session";
  const body = Buffer.from([0, 254, 13, 10, 255]);
  using site = await productionFixture(
    flags,
    undefined,
    (_, res) => {
      res.writeHead(409, { "Cache-Control": "public" }).end(body);
    },
    studioSite.proxyChain,
  );
  const reply = await site.read(target, signed(target));
  expect(reply.status).toBe(409);
  expect(reply.data).toEqual(body);
  expect(reply.headers["cache-control"]).toBe("no-store");
});

it("keeps no-store and no-transform on Studio event streams", async () => {
  const target = "/studio/cloud-api/events";
  using site = await productionFixture(
    flags,
    undefined,
    (_, res) => {
      res
        .writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "public, max-age=60",
        })
        .end("data: 1\n\n");
    },
    studioSite.proxyChain,
  );
  const reply = await site.read(target, { ...signed(target), accept: "text/event-stream" });
  expect(reply.status).toBe(200);
  expect(reply.headers["cache-control"]).toBe("no-store, no-transform");
  expect(reply.headers["x-accel-buffering"]).toBe("no");
});

it("forwards a signed OAuth POST from a Cloudflare IPv6 client", async () => {
  const target = "/studio/oauth";
  const client = "2a06:98c0:3600::103";
  using site = await productionFixture(
    flags,
    undefined,
    (req, res) => res.end(req.headers["x-forwarded-for"]),
    studioSite.proxyChain,
  );
  const reached = vi.fn<() => void>();
  site.upstreamServer.on("request", reached);
  const reply = await site.read(
    target,
    {
      host: new URL(studioSite.origin).host,
      ...studioProof(key, target, "POST", client),
    },
    "POST",
  );
  expect([reply.status, reached.mock.calls.length, reply.body]).toEqual([200, 1, client]);
});

it("rejects absent, expired, replayed and mismatched proofs before reaching Game", async () => {
  const target = "/studio/oauth";
  const client = "2a06:98c0:3600::103";
  const proof = (age = 0) => ({
    host: new URL(studioSite.origin).host,
    ...studioProof(key, target, "POST", client, age),
  });
  using site = await productionFixture(flags, undefined, undefined, studioSite.proxyChain);
  const reached = vi.fn<() => void>();
  site.upstreamServer.on("request", reached);
  const prior = proof();
  expect((await site.read(target, prior, "POST")).status).toBe(200);
  expect(reached).toHaveBeenCalledOnce();
  reached.mockClear();
  const missing = new Map(Object.entries(proof()));
  missing.delete("x-od-studio-signature");
  for (const headers of [
    Object.fromEntries(missing),
    prior,
    proof(61),
    { ...proof(), "x-od-studio-client-ip": visitor },
    { ...proof(), "x-forwarded-for": client + ", 192.0.2.1" },
    { ...proof(), "x-forwarded-for": "" },
    ...["::", "0.0.0.0", "::ffff:0.0.0.0", "bad"].map((ip) => ({
      host: new URL(studioSite.origin).host,
      ...studioProof(key, target, "POST", ip),
    })),
  ])
    expect((await site.read(target, headers, "POST")).status).toBe(403);
  expect(reached).not.toHaveBeenCalled();
});
