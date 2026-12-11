import { initialPointer } from "./pointers/model.ts";
import { motionStartupReader } from "./motion-document.ts";
import { createGateway, type GatewayOptions } from "./app.ts";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  STAGING_APP_ARCHIVE_PREFIX,
  STAGING_ARCHIVE_BUCKET,
  STAGING_ARCHIVE_READER,
  STAGING_POINTER_READER,
  STAGING_POINTER_TABLE,
  STAGING_REGION,
  STAGING_MOTION_SERVICE,
  STAGING_GAME_SERVICE,
} from "../../../registry/staging-release.ts";
import {
  readAppArchivePrefix,
  readArchiveSettings,
  readFeatureSettings,
  readPointerSettings,
  readPreviewSettings,
} from "./env.ts";

const settings = {
  OD_DEPLOYMENT_ENV: "staging",
  OD_POINTER_DDB_ENABLED: "1",
  OD_POINTER_DDB_TABLE: STAGING_POINTER_TABLE,
  OD_POINTER_DDB_REGION: STAGING_REGION,
  OD_POINTER_DDB_READ_ROLE_ARN: STAGING_POINTER_READER,
  OD_APP_ARCHIVE_PREFIX: STAGING_APP_ARCHIVE_PREFIX,
  OD_ASSET_ARCHIVE_BUCKET: STAGING_ARCHIVE_BUCKET,
  OD_ASSET_ARCHIVE_REGION: STAGING_REGION,
  AWS_ROLE_ARN: STAGING_ARCHIVE_READER,
  AWS_WEB_IDENTITY_TOKEN_FILE: "/var/run/staging-token",
  AWS_PROFILE: undefined,
  OD_APP_STORE: undefined,
  OD_FEATURE_DDB_TABLE: undefined,
  OD_FEATURE_DDB_READ_ROLE_ARN: undefined,
  OD_PR_PREVIEW_ROLE_ARN: undefined,
};
beforeEach(() => {
  for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());

it("admits only the staging store and distinct projected archive and pointer readers", () => {
  expect(readPointerSettings()).toEqual({
    table: STAGING_POINTER_TABLE,
    region: STAGING_REGION,
    roleArn: STAGING_POINTER_READER,
    webIdentityTokenFile: settings.AWS_WEB_IDENTITY_TOKEN_FILE,
  });
  expect(readAppArchivePrefix()).toBe(STAGING_APP_ARCHIVE_PREFIX);
  expect(readArchiveSettings()).toMatchObject({
    bucket: STAGING_ARCHIVE_BUCKET,
    region: STAGING_REGION,
    roleArn: STAGING_ARCHIVE_READER,
  });
  vi.stubEnv("OD_FEATURE_DDB_ENABLED", "1");
  vi.stubEnv("OD_PR_PREVIEW_CONFIG", "/preview");
  expect(readFeatureSettings()).toBeUndefined();
  expect(readPreviewSettings()).toBeUndefined();
});

it.each([
  ["OD_POINTER_DDB_TABLE", "refly-test-od-release-pointers"],
  ["OD_POINTER_DDB_REGION", "us-west-2"],
  ["OD_POINTER_DDB_READ_ROLE_ARN", STAGING_ARCHIVE_READER],
  ["OD_POINTER_DDB_READ_ROLE_ARN", undefined],
  ["OD_POINTER_DDB_TABLE", undefined],
  ["OD_APP_ARCHIVE_PREFIX", "app-releases/test/"],
  ["OD_APP_ARCHIVE_PREFIX", undefined],
  ["OD_ASSET_ARCHIVE_BUCKET", STAGING_ARCHIVE_BUCKET.replace("staging", "test")],
  ["OD_ASSET_ARCHIVE_BUCKET", undefined],
  ["OD_ASSET_ARCHIVE_REGION", "us-west-2"],
  ["AWS_ROLE_ARN", STAGING_POINTER_READER],
  ["AWS_ROLE_ARN", STAGING_ARCHIVE_READER.replace("staging", "test")],
  ["AWS_WEB_IDENTITY_TOKEN_FILE", undefined],
  ["AWS_PROFILE", "local"],
  ["OD_APP_STORE", "/store"],
  ["OD_FEATURE_DDB_TABLE", STAGING_POINTER_TABLE],
  ["OD_FEATURE_DDB_READ_ROLE_ARN", STAGING_POINTER_READER],
  ["OD_PR_PREVIEW_ROLE_ARN", STAGING_ARCHIVE_READER],
] as const)("rejects the staging pointer configuration with invalid %s", (key, value) => {
  vi.stubEnv(key, value);
  expect(() => readPointerSettings()).toThrow(/staging|Test asset archive/i);
});

it.each(["test", "prod", "gr-a", ""])("rejects staging readers in %s", (env) => {
  vi.stubEnv("OD_DEPLOYMENT_ENV", env);
  expect(() => readPointerSettings()).toThrow(/staging|Test asset archive/i);
  expect(() => readAppArchivePrefix()).toThrow(/staging|Test asset archive/i);
  expect(() => readArchiveSettings()).toThrow(/staging|Test asset archive/i);
});

it("leaves staging delivery disabled by default", () => {
  vi.stubEnv("OD_POINTER_DDB_ENABLED", undefined);
  vi.stubEnv("OD_APP_ARCHIVE_PREFIX", undefined);
  expect(readPointerSettings()).toBeUndefined();
  expect(readAppArchivePrefix()).toBeUndefined();
});

it.each([
  ["staging", "game", "test-table", STAGING_REGION],
  ["staging", "game", STAGING_POINTER_TABLE, "us-west-2"],
  ["staging", "motion", STAGING_POINTER_TABLE, STAGING_REGION],
  ["test", "game", STAGING_POINTER_TABLE, STAGING_REGION],
])("refuses CLI scope %s %s %s %s before contacting AWS", (environment, app, table, region) => {
  const result = spawnSync(
    process.execPath,
    [
      "scripts/releases/motion-release.ts",
      "status",
      "--environment",
      environment,
      "--app",
      app,
      "--table",
      table,
      "--region",
      region,
    ],
    { encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Staging pointer");
});

it.each([
  "http://openmotion-api.openmotion.svc.cluster.local",
  "http://motion.example",
  STAGING_MOTION_SERVICE + "/",
])("rejects foreign or inexact staging service %s", (serviceUrl) => {
  expect(() =>
    createGateway({
      deployment: "staging",
      registry: { products: [{ name: "motion", serviceUrl }] },
    }),
  ).toThrow("requires isolated synthetic services");
});

it("keeps the archive off with the isolated IRSA role injected", () => {
  for (const key of [
    "OD_POINTER_DDB_ENABLED",
    "OD_APP_ARCHIVE_PREFIX",
    "OD_ASSET_ARCHIVE_BUCKET",
    "OD_ASSET_ARCHIVE_REGION",
  ])
    vi.stubEnv(key, undefined);
  expect(readArchiveSettings()).toBeUndefined();
  vi.stubEnv("AWS_ROLE_ARN", STAGING_ARCHIVE_READER.replace("staging", "test"));
  expect(() => readArchiveSettings()).toThrow("Invalid staging archive");
});

it.each([
  { motionStore: "/local" },
  { appStore: "/local" },
  {
    registry: {
      products: [{ name: "motion", serviceUrl: STAGING_MOTION_SERVICE }],
      motionDelivery: "import-map" as const,
    },
  },
  {
    registry: {
      products: [{ name: "game", serviceUrl: STAGING_GAME_SERVICE }],
      appDelivery: ["game"],
    },
  },
] satisfies Partial<GatewayOptions>[])(
  "rejects incomplete or local staging delivery",
  (options) => {
    expect(() =>
      createGateway({ deployment: "staging", registry: { products: [] }, ...options }),
    ).toThrow(/Staging requires packaged Motion|Staging App delivery/);
  },
);

it.each([
  { environment: "test", stable: "a".repeat(64), emergencyFallback: "a".repeat(64) },
  { stable: "b4" },
  { stable: "a".repeat(64), candidate: "b4", emergencyFallback: "a".repeat(64) },
  { stable: "a".repeat(64), emergencyFallback: "b4" },
])("does not resolve a foreign or mutable pointer graph", async (invalid) => {
  const { audit: _, ...initial } = initialPointer({ environment: "staging", app: "game" });
  const metadata = vi.fn<() => Promise<unknown>>();
  const read = motionStartupReader(
    metadata,
    "/missing",
    { products: [] },
    async () => ({ ...initial, ...invalid }),
    "game",
    "staging",
  );
  expect((await read())()).toEqual({ mismatch: true, unavailable: true });
  expect(metadata).not.toHaveBeenCalled();
});
