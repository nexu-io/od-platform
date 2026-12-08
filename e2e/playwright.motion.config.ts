import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { chromePath, ci, motionSmoke, publicParity } from "./env.ts";
import { mockOrigin } from "./motion-smoke/motion-api.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const gatewayPort = 18861;
const localBaseURL = `http://127.0.0.1:${gatewayPort}`;
const { baseURL, image, shellDir, storageState, requiredCapability } = motionSmoke;
const capabilityRefusal = /@capability-refusal/;

export default defineConfig({
  testDir: "motion-smoke",
  ...(requiredCapability ? { grep: capabilityRefusal } : { grepInvert: capabilityRefusal }),
  outputDir: "test-results/motion",
  timeout: baseURL ? 180_000 : 30_000,
  expect: { timeout: 10_000 },
  workers: 1,
  forbidOnly: ci,
  reporter: ci ? [["list"], ["github"]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: baseURL ?? localBaseURL,
    locale: "en-US",
    acceptDownloads: true,
    trace: "retain-on-failure",
    ...(baseURL && storageState ? { storageState: resolve(root, storageState) } : {}),
    launchOptions: {
      ...(chromePath ? { executablePath: chromePath } : {}),
      ...(publicParity ? { args: ["--disable-http2", "--disable-quic"] } : {}),
    },
  },
  webServer:
    !baseURL && (image || shellDir)
      ? [
          {
            command: "node e2e/motion-smoke/mock-motion-server.ts",
            cwd: root,
            url: `${mockOrigin}/healthz`,
            reuseExistingServer: false,
            stdout: "pipe",
          },
          {
            command: image
              ? `exec docker run --rm --network host --env PORT --env OD_SHUTDOWN_TIMEOUT_MS=2000 --env OD_REGISTRY_PATH=/tmp/od-smoke-registry.json --env OD_CAMPAIGNS_PATH=/tmp/od-smoke-campaigns.json --volume "$OD_REGISTRY_PATH:/tmp/od-smoke-registry.json:ro" --volume "$OD_CAMPAIGNS_PATH:/tmp/od-smoke-campaigns.json:ro" -- "$OD_SMOKE_IMAGE"`
              : "node apps/gateway/src/main.ts",
            cwd: root,
            url: `${localBaseURL}/healthz`,
            env: {
              PORT: String(gatewayPort),
              OD_REGISTRY_PATH: resolve(
                root,
                motionSmoke.registryPath ?? "e2e/motion-smoke/registry.json",
              ),
              ...(motionSmoke.motionStore && {
                OD_MOTION_STORE: resolve(root, motionSmoke.motionStore),
              }),
              OD_CAMPAIGNS_PATH: resolve(root, "e2e/motion-smoke/campaigns.json"),
              ...(!image && shellDir ? { OD_SHELL_DIR: resolve(root, shellDir) } : {}),
            },
            ...(image
              ? {
                  timeout: 120_000,
                  gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5_000 },
                }
              : {}),
            reuseExistingServer: false,
          },
        ]
      : [],
});
