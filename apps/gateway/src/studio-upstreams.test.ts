import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  client,
  productionFixture,
  siteUpstream,
  studioEnvironment,
  studioProof,
  studioSite,
} from "../../../scripts/lib/production-site-fixture.ts";

vi.hoisted(() => vi.stubEnv("OD_STUDIO_GATEWAY", "1"));

const key = randomBytes(32);
const host = new URL(studioSite.origin).host;
const gateway = () =>
  productionFixture(
    { forward: true, motion: false, game: false },
    undefined,
    undefined,
    studioSite.proxyChain,
  );
const proof = (path: string, method = "GET") => ({
  host,
  ...studioProof(key, path, method, client),
});

beforeEach(() => {
  for (const [name, value] of Object.entries(studioEnvironment(key))) vi.stubEnv(name, value);
});
afterEach(() => vi.unstubAllEnvs());

it("keeps the entire signed Studio target with Game by default", async () => {
  using site = await gateway();
  for (const path of [
    "/studio/api/design?a=1",
    "/studio/api/opentv/",
    "/studio/api/internal/session",
  ]) {
    expect((await site.read(path, proof(path))).body).toBe(path);
    expect((await site.read(path, { host })).status).toBe(403);
  }
});

it("authenticates the original target before stripping only the Studio prefix", async () => {
  const seen: IncomingMessage[] = [];
  const cookies = ["session=one; HttpOnly", "lang=en"];
  const service = (name: string) =>
    siteUpstream((req, res) => {
      seen.push(req);
      res
        .writeHead(200, {
          "x-service": name,
          "set-cookie": cookies,
          "cache-control": "public",
          "access-control-allow-origin": req.headers.origin,
          "access-control-max-age": "3600",
        })
        .end(req.url);
    });
  using first = await service("design");
  using second = await service("opentv");
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", first.address.origin);
  vi.stubEnv("OD_OPENTV_UPSTREAM_URL", second.address.origin);
  using site = await gateway();
  const browser = {
    cookie: "session=one; lang=en",
    origin: studioSite.publicOrigin,
    "access-control-request-method": "POST",
    "access-control-request-headers": "content-type",
  };
  for (const name of ["design", "opentv"]) {
    for (const suffix of ["", "/list?key=%2f&key=a+b&&key="]) {
      const path = "/api/" + name + suffix;
      const target = "/studio" + path;
      const reply = await site.read(
        target,
        {
          ...browser,
          ...proof(target, "OPTIONS"),
          "x-od-public-origin": "spoof",
          "x-real-ip": "spoof",
          "x-od-canary-test": "secret",
          "x-original-host": "spoof",
        },
        "OPTIONS",
      );
      expect(reply.body).toBe(path);
      expect(reply.headers).toMatchObject({
        "x-service": name,
        "set-cookie": cookies,
        "cache-control": "no-store",
        "access-control-allow-origin": studioSite.publicOrigin,
      });
      expect(reply.headers["access-control-max-age"]).toBeUndefined();
      const headers = seen.at(-1)!.headers;
      expect(headers).toMatchObject({
        ...browser,
        host,
        "x-forwarded-host": host,
        "x-od-public-origin": studioSite.publicOrigin,
        "x-forwarded-for": client,
        "x-real-ip": client,
        "x-od-request-id": reply.headers["x-od-request-id"],
      });
      expect(
        Object.keys(headers).filter((header) =>
          /^(?:x-od-studio-|x-original-|x-od-canary-|cf-connecting-ip)/u.test(header),
        ),
      ).toEqual([]);
    }
  }
  for (const target of [
    "/studio/opentv-app/main.js",
    "/studio/api/designer",
    "/studio/design-api/",
  ]) {
    expect((await site.read(target, proof(target))).body).toBe(target);
  }
  expect(seen).toHaveLength(4);
});

it("logs unsigned Design requests before routing and excludes signed internal denials", async () => {
  using warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const reached = vi.fn<() => void>();
  using design = await siteUpstream(reached);
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", design.address.origin);
  using site = await gateway();
  site.upstreamServer.on("request", reached);
  const target = "/studio/api/design";
  const unsigned: Record<string, string> = {
    ...proof(target),
    cookie: "session=fixture",
    authorization: "Bearer fixture",
  };
  delete unsigned["x-od-studio-signature"];
  const reply = await site.read(target, unsigned);
  expect(reply.status).toBe(403);
  expect(reply.headers["cache-control"]).toBe("no-store");
  expect(reply.headers["x-od-request-id"]).toEqual(expect.any(String));
  const internal = "/studio/api/internal";
  expect((await site.read(internal, proof(internal))).status).toBe(403);
  expect(reached).not.toHaveBeenCalled();
  expect(warnings.mock.calls).toEqual([[expect.any(String)]]);
  expect(JSON.parse(String(warnings.mock.calls[0]?.[0]))).toEqual({
    event: "site_request_rejected",
    status: 403,
    reason: "missing_signature",
    hop: "client",
    hop_class: "ipv4",
    request_id: reply.headers["x-od-request-id"],
  });
});

it("rejects bad proofs, untrusted edges and internal requests without contacting any service", async () => {
  const reached = vi.fn<() => void>();
  using extra = await siteUpstream(reached);
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", extra.address.origin);
  using site = await gateway();
  site.upstreamServer.on("request", reached);
  const target = "/studio/api/design/list?tag=1";
  for (const headers of [
    { host },
    { ...proof(target), "x-od-studio-signature": "bad" },
    { ...proof(target), "x-forwarded-for": client + ", 192.0.2.13" },
    { ...proof(target), "x-od-studio-client-ip": "192.0.2.7" },
    { ...proof(target + "0"), "x-original-uri": target },
  ])
    expect((await site.read(target, headers)).status).toBe(403);
  for (const path of [
    "/studio/api/internal",
    "/studio/api/internal/session",
    "/studio/api%2Finternal",
  ]) {
    const reply = await site.read(path, proof(path));
    expect(reply.status).toBe(403);
    expect(reply.headers["cache-control"]).toBe("no-store");
  }
  expect(reached).not.toHaveBeenCalled();
  const fallback = "/studio/api/opentv?id=1";
  expect((await site.read(fallback, proof(fallback))).body).toBe(fallback);
});
