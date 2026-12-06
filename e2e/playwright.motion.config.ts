import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { chromePath, ci, motionSmoke } from "./env.ts";
import { mockOrigin } from "./motion-smoke/motion-api.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const gatewayPort = 18861;
const localBaseURL = `http://127.0.0.1:${gatewayPort}`;
const { baseURL, shellDir, storageState } = motionSmoke;

export default defineConfig({
  testDir: "motion-smoke",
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
    ...(chromePath ? { launchOptions: { executablePath: chromePath } } : {}),
  },
  webServer:
    shellDir && !baseURL
      ? [
          {
            command: "node e2e/motion-smoke/mock-motion-server.ts",
            cwd: root,
            url: `${mockOrigin}/healthz`,
            reuseExistingServer: false,
            stdout: "pipe",
          },
          {
            command: "node apps/gateway/src/main.ts",
            cwd: root,
            url: `${localBaseURL}/healthz`,
            env: {
              PORT: String(gatewayPort),
              OD_REGISTRY_PATH: resolve(root, "e2e/motion-smoke/registry.json"),
              OD_SHELL_DIR: resolve(root, shellDir),
            },
            reuseExistingServer: false,
          },
        ]
      : [],
});
