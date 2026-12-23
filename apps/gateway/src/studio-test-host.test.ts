import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  client,
  productionFixture,
  siteUpstream,
  studioEnvironment,
  studioProof,
  studioSite,
} from "../../../scripts/lib/production-site-fixture.ts";
import { readProductionSite } from "./env.ts";
import { siteMount } from "./production-route.ts";
import { productionRequestListener } from "./production-site.ts";

vi.hoisted(() => vi.stubEnv("OD_STUDIO_GATEWAY", "1"));

const testSite = {
  origin: "https://open-design-all-in-one-studio-origin.open-design.powerformer.net",
  publicOrigin: "https://open-design-all-in-one.open-design.powerformer.net",
  proxyChain: studioSite.proxyChain,
};
const host = new URL(testSite.origin).host;
const testKey = randomBytes(32);
const prodKey = randomBytes(32);
const prodEnv = studioEnvironment(prodKey);
const testEnv = {
  ...prodEnv,
  OD_DEPLOYMENT_ENV: "test",
  OD_STUDIO_SITE: JSON.stringify(testSite),
  OD_STUDIO_SAME_SITE_SIGNING_KEY: undefined,
  OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY: testKey.toString("hex"),
};

function gateway() {
  return productionFixture(
    { forward: true, motion: false, game: false },
    { deployment: "test", registry: { products: [] } },
    undefined,
    testSite.proxyChain,
  );
}

function proof(target: string, key = testKey, site = testSite) {
  return { host, ...studioProof(key, target, "GET", client, 0, true, site) };
}

beforeEach(() => {
  for (const [name, value] of Object.entries(testEnv)) vi.stubEnv(name, value);
});
afterEach(() => vi.unstubAllEnvs());

it("pins Test Studio to the Fixed Test Game service without ordinary Test delivery", () => {
  const site = readProductionSite()!;
  expect(siteMount(site)).toMatchObject({
    exitOrigin: testSite.origin,
    gameService: "http://opengame-api.open-design.svc.cluster.local",
  });
  expect(site.studio).toMatchObject({ deployment: "test", publicOrigin: testSite.publicOrigin });
  expect(() =>
    productionRequestListener({ deployment: "prod", registry: { products: [] } }, site),
  ).toThrow("Invalid production site");
});

it.each([
  ["OD_DEPLOYMENT_ENV", "staging"],
  ["OD_DEPLOYMENT_ENV", undefined],
  ["OD_STUDIO_SAME_SITE_SIGNING_KEY", prodEnv.OD_STUDIO_SAME_SITE_SIGNING_KEY],
  ["OD_STUDIO_SAME_SITE_SIGNING_KEY", ""],
  ["OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY", undefined],
  ["OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY", "a".repeat(63)],
  ["OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY", "A".repeat(64)],
  ["OD_STUDIO_SITE", prodEnv.OD_STUDIO_SITE],
  ["OD_TEST_SITE_HOST", new URL(testSite.publicOrigin).host],
  ["OD_GAME_FULL_SITE_URL", "http://opengame-api.opengame.svc.cluster.local"],
  ["OD_PROD_GAME_MOUNT", "1"],
  ["OD_PROD_MOTION_MOUNT", "1"],
  ["OD_PROD_FULL_SITE", "0"],
  ["OD_ACCOUNT_ROLLOUT", "1"],
  ["OD_POINTER_DDB_ENABLED", "1"],
  ["OD_STUDIO_ROUTER_SIGNING_KEY", "present"],
] as const)("rejects conflicting or invalid Test setting %s", (name, value) => {
  vi.stubEnv(name, value);
  expect(readProductionSite).toThrow(/Studio|OD_STUDIO_|Production routing/u);
});

it.each([
  { origin: studioSite.origin },
  { publicOrigin: studioSite.publicOrigin },
  { origin: testSite.origin + ".invalid" },
  { publicOrigin: "https://apps.open-design.powerformer.net" },
  { proxyChain: "127.0.0.1/32" },
  { gameService: "http://other" },
])("refuses any substitution in the Test site %j", (change) => {
  vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...testSite, ...change }));
  expect(readProductionSite).toThrow("Invalid OD_STUDIO_SITE");
});

it("rejects Test secrets and either Test origin on the production gateway", () => {
  for (const [name, value] of Object.entries(prodEnv)) vi.stubEnv(name, value);
  expect(readProductionSite).toThrow("OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY");
  vi.stubEnv("OD_STUDIO_TEST_SAME_SITE_SIGNING_KEY", undefined);
  for (const change of [{ origin: testSite.origin }, { publicOrigin: testSite.publicOrigin }]) {
    vi.stubEnv("OD_STUDIO_SITE", JSON.stringify({ ...studioSite, ...change }));
    expect(readProductionSite).toThrow("Invalid OD_STUDIO_SITE");
  }
});

it("requires a Test proof over both fixed origins and the original target", async () => {
  const reached = vi.fn<() => void>();
  using service = await siteUpstream(reached);
  vi.stubEnv("OD_DESIGN_UPSTREAM_URL", service.address.origin);
  using site = await gateway();
  site.upstreamServer.on("request", reached);
  const path = "/studio/api/design/list";
  for (const headers of [
    { host },
    proof(path, prodKey),
    {
      ...proof(path, testKey, studioSite),
      "x-forwarded-host": new URL(testSite.publicOrigin).host,
    },
    { ...proof(path), host: new URL(studioSite.origin).host },
    { ...proof(path), "x-forwarded-host": new URL(studioSite.publicOrigin).host },
    { ...proof(path), "x-forwarded-for": client + ", 192.0.2.1" },
    { ...proof("/api/design/list"), "x-original-uri": path },
  ])
    expect((await site.read(path, headers)).status).toBe(403);
  expect(reached).not.toHaveBeenCalled();
});

const apiService = (name: string) =>
  siteUpstream((req, res) =>
    res
      .writeHead(200, {
        "x-service": name,
        "x-public": req.headers["x-od-public-origin"],
        "x-host": req.headers.host,
      })
      .end(req.url),
  );

it.each([true, false])(
  "routes signed Test traffic with API overrides enabled=%s",
  async (enabled) => {
    using design = await apiService("design");
    using tv = await apiService("opentv");
    if (enabled) {
      vi.stubEnv("OD_DESIGN_UPSTREAM_URL", design.address.origin);
      vi.stubEnv("OD_OPENTV_UPSTREAM_URL", tv.address.origin);
    }
    using site = await gateway();
    const game = vi.fn<() => void>();
    site.upstreamServer.on("request", game);
    for (const path of [
      "/studio/api/internal",
      "/studio/api/internal/session",
      "/studio/api%2Finternal",
    ]) {
      expect((await site.read(path, proof(path))).status).toBe(403);
    }
    expect(game).not.toHaveBeenCalled();
    for (const name of ["design", "opentv"]) {
      const path = "/api/" + name + "/list?tag=%2F&tag=hello+world";
      const target = "/studio" + path;
      const reply = await site.read(target, { ...proof(target), "x-od-public-origin": "spoof" });
      expect(reply.body).toBe(enabled ? path : target);
      expect(reply.headers).toMatchObject(
        enabled
          ? { "x-service": name, "x-public": testSite.publicOrigin, "x-host": host }
          : { "x-original": "1" },
      );
    }
    const target = "/studio/opentv-app/main.js?raw=1";
    const signed = proof(target);
    expect((await site.read(target, signed)).body).toBe(target);
    expect((await site.read(target, signed)).status).toBe(403);
    expect(game).toHaveBeenCalledTimes(enabled ? 1 : 3);
  },
);
