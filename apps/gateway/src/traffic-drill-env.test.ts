import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function settings(deployment: string, enabled: string | undefined, metrics = "8080") {
  vi.stubEnv("OD_DEPLOYMENT_ENV", deployment);
  vi.stubEnv("OD_TRAFFIC_DRILL_ENABLED", enabled);
  vi.stubEnv("OD_METRICS_PORT", metrics);
  vi.stubEnv("OD_TRAFFIC_DRILL_WRITER_PASSWORD", "a".repeat(64));
  vi.stubEnv("OD_TRAFFIC_DRILL_GRANT_PASSWORD", "b".repeat(64));
  vi.stubEnv("OD_TRAFFIC_DRILL_AUTHORITY_PASSWORD", "c".repeat(64));
  vi.stubEnv(
    "OD_TRAFFIC_DRILL_CA",
    "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----",
  );
  vi.resetModules();
  return import("./env.ts");
}

it.each(["prod", "gr-a", "local", "preview"])(
  "never requests traffic drill in %s",
  async (deployment) => {
    const env = await settings(deployment, "1");
    expect(env.testTrafficDrillRequested).toBe(false);
    expect(env.readTrafficDrillSettings()).toBeUndefined();
  },
);

it("is off by default and rejects incomplete Test activation", async () => {
  expect((await settings("test", undefined)).readTrafficDrillSettings()).toBeUndefined();
  const requested = await settings("test", "1", "9090");
  expect(requested.testTrafficDrillRequested).toBe(true);
  expect(requested.readTrafficDrillSettings()).toBeUndefined();
  const valid = await settings("test", "1");
  expect(valid.readTrafficDrillSettings()).toBeDefined();
  vi.stubEnv("OD_TRAFFIC_DRILL_GRANT_PASSWORD", "a".repeat(64));
  expect(valid.readTrafficDrillSettings()).toBeUndefined();
});
