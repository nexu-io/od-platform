import { afterEach, expect, it, vi } from "vitest";
import { TEST_APP_ARCHIVE_PREFIX } from "../../../registry/motion-delivery.ts";
import { appArtifactArchive, isAppArchivePath } from "./app-artifact-archive.ts";
import { readAppArchivePrefix } from "./env.ts";

const root = "/" + TEST_APP_ARCHIVE_PREFIX + "game/" + "a".repeat(64);
it.each(["/release.json", "/files/App.js", "/files/assets/chunk-12345678.js"])(
  "allows the exact archived graph object %s",
  (file) => expect(isAppArchivePath(root + file, TEST_APP_ARCHIVE_PREFIX)).toBe(true),
);
it.each(["/pointer.json", "/files/../App.js", "/files/App.js.map", "/files/%2e%2e/App.js"])(
  "rejects non-graph archive path %s",
  (file) => expect(isAppArchivePath(root + file, TEST_APP_ARCHIVE_PREFIX)).toBe(false),
);

afterEach(() => vi.unstubAllEnvs());

it("requires the exact Test asset bucket, prefix, region and no file store", () => {
  vi.stubEnv("OD_APP_ARCHIVE_PREFIX", TEST_APP_ARCHIVE_PREFIX);
  vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
  vi.stubEnv("OD_ASSET_ARCHIVE_BUCKET", "refly-test-od-gateway-assets-123456789012");
  vi.stubEnv("OD_ASSET_ARCHIVE_REGION", "us-east-1");
  vi.stubEnv("OD_APP_STORE", undefined);
  expect(readAppArchivePrefix()).toBe(TEST_APP_ARCHIVE_PREFIX);
  vi.stubEnv("OD_APP_STORE", "/store");
  expect(() => readAppArchivePrefix()).toThrow("requires Test asset archive");
  vi.stubEnv("OD_APP_STORE", undefined);
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(() => readAppArchivePrefix()).toThrow("requires Test asset archive");
});

it("does not cache invalid or missing release descriptors", async () => {
  const archive = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(new Response("{}", { headers: { "Content-Length": "2" } }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const store = appArtifactArchive(archive, "game");
  await expect(store.read("a".repeat(64))).rejects.toThrow("Invalid Motion manifest");
  await expect(store.read("a".repeat(64))).rejects.toThrow("metadata unavailable");
  expect(archive).toHaveBeenCalledTimes(2);
});
