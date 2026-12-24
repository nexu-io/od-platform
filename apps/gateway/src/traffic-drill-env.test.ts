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

it.each([
  ["prod", "1", "prod"],
  ["prod", "true", undefined],
  ["prod", " 1", undefined],
  ["prod", undefined, undefined],
  ["test", "0", "test"],
  ["staging", "1", undefined],
  ["gr-a", "1", undefined],
  ["production", "1", undefined],
  ["", "1", undefined],
] as const)("binds observation to deployment %s and opt-in %s", async (target, flag, expected) => {
  vi.stubEnv("OD_PROD_HTTP_OBSERVATION", flag);
  const env = await settings(target, undefined);
  expect(env.observationEnv).toBe(expected);
  expect(env.readMetricsPort(8787)).toBe(expected ? 8080 : undefined);
  expect(env.testTrafficDrillRequested).toBe(false);
});

it.each([
  ["prod", "10.2.1.4", "10.2.1.4"],
  ["prod", "0.0.0.0", undefined],
  ["prod", "invalid", undefined],
  ["test", "10.2.1.4", undefined],
] as const)(
  "limits the ops bind address to production IPv4 (%s, %s)",
  async (target, ip, expected) => {
    vi.stubEnv("OD_PROD_HTTP_OBSERVATION", "1");
    vi.stubEnv("OD_PROD_OPS_POD_IP", ip);
    expect((await settings(target, undefined)).opsPodIp).toBe(expected);
  },
);

it("keeps the production metrics listener separate and the Test drill off", async () => {
  vi.stubEnv("OD_PROD_HTTP_OBSERVATION", "1");
  const env = await settings("prod", "1");
  expect(env.readTrafficDrillSettings()).toBeUndefined();
  expect(env.readMetricsPort(8787)).toBe(8080);
  expect(() => env.readMetricsPort(8080)).toThrow("distinct from PORT");
  vi.stubEnv("OD_METRICS_PORT", "65536");
  expect(() => env.readMetricsPort(8787)).toThrow("valid port");
});
