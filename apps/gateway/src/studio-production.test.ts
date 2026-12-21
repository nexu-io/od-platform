import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { studioEnvironment, studioSite } from "../../../scripts/lib/production-site-fixture.ts";
import { readProductionSite } from "./env.ts";
import { siteMount } from "./production-route.ts";

vi.hoisted(() => vi.stubEnv("OD_STUDIO_GATEWAY", "1"));

beforeEach(() => {
  for (const [name, value] of Object.entries(studioEnvironment(randomBytes(32))))
    vi.stubEnv(name, value);
});
afterEach(() => vi.unstubAllEnvs());

it("binds the dedicated gateway to the production Game service without mounts", () => {
  const site = readProductionSite()!;
  expect(siteMount(site).gameService).toBe("http://opengame-api.opengame.svc.cluster.local");
  expect(site).toMatchObject({ forward: true, motion: false, game: false });
  expect(site.sameSiteRouter?.origin.origin).toBe(studioSite.publicOrigin);
  expect(site.studioPassthrough).toBe(site.sameSiteRouter?.verify);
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
