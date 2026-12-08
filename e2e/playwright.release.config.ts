import { defineConfig, devices } from "@playwright/test";
import { chromePath, ci } from "./env.ts";

export default defineConfig({
  testDir: "release-consistency",
  outputDir: "test-results/release-consistency",
  timeout: 180_000,
  workers: 1,
  forbidOnly: ci,
  reporter: ci ? [["list"], ["github"]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    locale: "en-US",
    serviceWorkers: "block",
    trace: "retain-on-failure",
    ...(chromePath && { launchOptions: { executablePath: chromePath } }),
  },
});
