import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { chromePath, rehearsal } from "./env.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (!rehearsal.baseURL || !rehearsal.digest) {
  throw new Error("Set OD_REHEARSAL_BASE_URL and OD_REHEARSAL_DIGEST");
}
const origin = new URL(rehearsal.baseURL);
if (
  origin.protocol !== "https:" ||
  origin.port !== "" ||
  origin.href !== origin.origin + "/" ||
  !["gr-a.powerformer.net", "apps-test.powerformer.net", "apps-staging.open-design.ai"].includes(
    origin.hostname,
  )
) {
  throw new Error("Rehearsal is restricted to the approved private or lane targets");
}

export default defineConfig({
  testDir: "rehearsal",
  testMatch: "rehearsal.spec.ts",
  outputDir: "test-results/rehearsal",
  timeout: 180_000,
  workers: 1,
  forbidOnly: true,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: origin.origin,
    serviceWorkers: "block",
    trace: "off",
    screenshot: "off",
    video: "off",
    ...(rehearsal.accessState ? { storageState: resolve(root, rehearsal.accessState) } : {}),
    launchOptions: chromePath ? { executablePath: chromePath } : {},
  },
});
