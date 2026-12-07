import { defineConfig } from "@playwright/test";
import { ci } from "./env.ts";
import { visualProfiles } from "./visual/profiles.ts";

export default defineConfig({
  testDir: "visual",
  outputDir: "test-results/visual",
  globalTeardown: "./visual/report.ts",
  workers: 3,
  fullyParallel: true,
  forbidOnly: ci,
  timeout: 90_000,
  reporter: [["list"]],
  projects: visualProfiles.map(({ name, viewport, colorScheme, hasTouch }) => ({
    name,
    use: { viewport, colorScheme, hasTouch },
  })),
});
