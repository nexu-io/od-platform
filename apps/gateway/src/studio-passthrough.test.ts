import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  direct,
  productionFixture,
  siteUpstream,
} from "../../../scripts/lib/production-site-fixture.ts";
import { config, studioPreview } from "../../../scripts/lib/test-site-fixture.ts";
import { readProductionSite } from "./env.ts";
import { productionRequestListener } from "./production-site.ts";

const chain = direct + ";10.10.0.0/24;172.64.0.0/13,2a06:98c0::/29";
const worker = "2a06:98c0:3600::103";
const host = new URL(config.origin).host;
const publicHost = new URL(studioPreview).host;
const flags = { forward: true, motion: false, game: false };
const options = { deployment: "test" as const, registry: { products: [] } };
const cookie = "om_session=one; omm_session=two; __Secure-od-motion-test=three";
function router(path: string) {
  return {
    host,
    cookie,
    "x-forwarded-host": publicHost,
    "x-forwarded-proto": "https",
    "x-forwarded-for": worker + ", 172.64.32.10, 10.10.0.2",
    "cf-connecting-ip": worker,
    "x-od-public-origin": studioPreview,
    "x-od-studio-hop": "1",
    "x-original-uri": path,
  };
}

beforeEach(() => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
  vi.stubEnv("OD_TEST_SITE_HOST", host);
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...config, proxyChain: chain }));
  vi.stubEnv("OD_PROD_FULL_SITE", "1");
  vi.stubEnv("OD_PROD_MOTION_MOUNT", "0");
  vi.stubEnv("OD_PROD_GAME_MOUNT", "0");
  vi.stubEnv("OD_PROD_PROXY_CHAIN", chain);
});
afterEach(() => vi.unstubAllEnvs());

it("keeps sm 100 separate from mounted delivery and other sites", () => {
  const site = readProductionSite()!;
  expect(site.studioPassthrough).toBe(true);
  expect(() =>
    productionRequestListener(
      { ...options, registry: { products: [], gameTestPartition: "stale" } },
      site,
      false,
    ),
  ).toThrow("Invalid Test site");
  for (const key of [
    "OD_POINTER_DDB_ENABLED",
    "OD_APP_ARCHIVE_PREFIX",
    "OD_PROD_GAME_MOUNT",
    "OD_ACCOUNT_ROLLOUT",
    "OD_PROD_MOTION_MOUNT",
  ]) {
    vi.stubEnv(key, "1");
    expect(readProductionSite).toThrow("Invalid Test site");
    vi.stubEnv(key, key.includes("MOUNT") ? "0" : undefined);
  }
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(readProductionSite).toThrow("Invalid Test site");
});

it("delivers the OpenGame response unchanged on the original Studio target", async () => {
  const cookies = [
    "om_session=a; Path=/studio; HttpOnly; Secure",
    "omm_session=b; Path=/studio/auth/legacy-handoff; Domain=" + publicHost,
  ];
  using upstream = await siteUpstream((req, res) => {
    const redirect = req.url?.startsWith("/studio/auth/");
    res
      .writeHead(redirect ? 302 : 200, {
        ...(redirect && { Location: "/studio/?ok=1" }),
        "Set-Cookie": cookies,
        "Cache-Control": redirect ? "private, no-store" : "public, max-age=60",
        Vary: "Accept-Encoding",
        ETag: '"original"',
      })
      .end(req.url);
  });
  using gateway = await productionFixture(flags, options, upstream, chain);
  for (const path of [
    "/studio",
    "/studio/",
    "/studio/studios/game",
    "/studio/motion",
    "/studio/editor/123",
    "/studio/api/motion/runtime-config",
    "/studio/cloud-api/projects?q=a%20b&q=%2B",
    "/studio/motion-api/games",
    "/studio/design-api/list",
    "/studio/auth/login",
    "/studio/auth/legacy-handoff/start",
    "/studio/editor-assets/chunks/en.js",
    "/studio/design-system/app.css",
    "/studio/guide-assets/demo.webp",
  ]) {
    const original = await upstream.directRead(publicHost, path);
    const actual = await gateway.read(path, router(path));
    expect(actual.status).toBe(original.status);
    expect(actual.data).toEqual(original.data);
    for (const key of ["location", "set-cookie", "cache-control", "etag", "vary", "content-length"])
      expect(actual.headers[key]).toEqual(original.headers[key]);
    expect(Object.keys(actual.headers).filter((key) => key.startsWith("x-od-"))).toEqual([]);
  }
});

it("sends one verified public host, preserving browser headers, body and all cookies", async () => {
  const path = "/studio/auth/one-tap/finish?x=1&x=2";
  const body = JSON.stringify({ label: "测试" });
  const browser = {
    cookie,
    origin: studioPreview,
    referer: studioPreview + "/studio/",
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(body)),
  };
  const seen =
    vi.fn<
      (
        method: string | undefined,
        path: string | undefined,
        headers: IncomingMessage["headers"],
        body: string,
      ) => void
    >();
  using gateway = await productionFixture(
    flags,
    options,
    async (req, res) => {
      seen(req.method, req.url, req.headers, await text(req));
      res.writeHead(201).end();
    },
    chain,
  );
  const req = gateway.start(
    path,
    { ...router(path), ...browser, "x-forwarded-port": "1234", "x-real-ip": "192.0.2.9" },
    "POST",
  );
  const result = once(req, "response");
  req.end(body);
  const [response] = (await result) as [IncomingMessage];
  response.resume();
  expect(response.statusCode).toBe(201);
  expect(seen).toHaveBeenCalledWith(
    "POST",
    path,
    expect.objectContaining({
      ...browser,
      host: publicHost,
      "x-forwarded-host": publicHost,
      "x-forwarded-for": worker,
      "x-forwarded-port": "443",
      "x-real-ip": worker,
      "x-od-public-origin": studioPreview,
    }),
    body,
  );
  for (const key of ["x-od-studio-hop", "x-original-uri", "cf-connecting-ip"])
    expect(seen.mock.calls[0]![2]).not.toHaveProperty(key);
});

it("rejects direct clients, mismatched routes and forged hops before reaching OpenGame", async () => {
  const seen = vi.fn<() => void>();
  using gateway = await productionFixture(
    flags,
    options,
    (_, res) => {
      seen();
      res.end();
    },
    chain,
  );
  const path = "/studio/";
  expect((await gateway.read(path, { host })).status).toBe(403);
  for (const extra of [
    { host: publicHost },
    { "x-forwarded-host": host },
    { "x-forwarded-proto": "http" },
    { "x-original-uri": "/studio" },
    { "x-od-public-origin": "https://wrong.invalid" },
    { "x-od-studio-hop": "0" },
    { "cf-connecting-ip": "192.0.2.1" },
    { "x-forwarded-for": worker + ", 172.64.32.10, 192.0.2.1" },
    { "x-forwarded-for": worker + ", 192.0.2.1, 10.10.0.2" },
    { "x-forwarded-for": "192.0.2.1, 172.64.32.10, 10.10.0.2", "cf-connecting-ip": "192.0.2.1" },
  ]) {
    expect((await gateway.read(path, { ...router(path), ...extra })).status).toBe(403);
  }
  for (const other of [
    "/",
    "/studios/game",
    "/studio/../api",
    "/studio/%2e%2e/auth",
    "/studio-other",
    "/motion",
    "/__od/registry",
  ])
    expect((await gateway.read(other, router(other))).status).toBe(400);
  gateway.drain();
  expect((await gateway.read(path, router(path))).status).toBe(503);
  expect(seen).not.toHaveBeenCalled();
});
