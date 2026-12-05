/**
 * Browser tests of the shell (B2a). Three shells are served, each behind its own gateway:
 *
 * - `dev`: the Vite dev server (React StrictMode, styles injected as <style>), with the fake
 *   products in `e2e/composition.json` and the registry in `e2e/registry.json`.
 * - `preview`: the same, built for production and served by `vite preview`.
 * - `empty`: a production build with no products and the repository's `registry/products.json`.
 *
 * Browser: Playwright's Chromium (`pnpm exec playwright install chromium`), or a Chrome given
 * by `OD_E2E_CHROME=/path/to/chrome`.
 */
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { chromePath, ci, tckOrigin } from "./env.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const shellDir = `${root}apps/shell`;
const out = `${root}e2e/.output`;
const port = { gateway: 18790, emptyGateway: 18791, dev: 15180, preview: 15181, empty: 15182 };

const gateway = (listen: number, registry: string) => ({
  command: `node apps/gateway/src/main.ts`,
  cwd: root,
  url: `http://127.0.0.1:${listen}/healthz`,
  env: { PORT: String(listen), OD_REGISTRY_PATH: `${root}${registry}` },
  reuseExistingServer: false,
});
const composed = {
  OD_COMPOSE: `${root}e2e/composition.json`,
  OD_GATEWAY_URL: `http://127.0.0.1:${port.gateway}`,
  VITE_OD_DIAGNOSTICS: "1",
};
const vite = `${shellDir}/node_modules/.bin/vite`;
// Vite 8 refuses a second dev or preview server for the same project; these run side by side
// (and next to a developer's own `pnpm dev`).
const lock = "--bypass-lock";

export default defineConfig({
  testDir: "tests",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: ci,
  retries: 0,
  reporter: ci ? [["list"], ["github"]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    trace: "retain-on-failure",
    ...(chromePath ? { launchOptions: { executablePath: chromePath } } : {}),
  },
  projects: [
    { name: "dev", use: { baseURL: `http://127.0.0.1:${port.dev}` }, testIgnore: /empty\.spec/ },
    {
      name: "preview",
      use: { baseURL: `http://127.0.0.1:${port.preview}` },
      testIgnore: /empty\.spec/,
    },
    { name: "empty", use: { baseURL: `http://127.0.0.1:${port.empty}` }, testMatch: /empty\.spec/ },
  ],
  webServer: [
    gateway(port.gateway, "e2e/registry.json"),
    gateway(port.emptyGateway, "registry/products.json"),
    {
      command: `${vite} --host 127.0.0.1 --port ${new URL(tckOrigin).port} --strictPort`,
      cwd: `${root}e2e/tck`,
      url: tckOrigin,
      reuseExistingServer: false,
    },
    {
      command: `${vite} --host 127.0.0.1 --port ${port.dev} --strictPort ${lock}`,
      cwd: shellDir,
      url: `http://127.0.0.1:${port.dev}`,
      env: composed,
      reuseExistingServer: false,
    },
    {
      command: `${vite} build --outDir ${out}/preview --emptyOutDir && ${vite} preview --outDir ${out}/preview --host 127.0.0.1 --port ${port.preview} --strictPort ${lock}`,
      cwd: shellDir,
      url: `http://127.0.0.1:${port.preview}`,
      env: composed,
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: `${vite} build --outDir ${out}/empty --emptyOutDir && ${vite} preview --outDir ${out}/empty --host 127.0.0.1 --port ${port.empty} --strictPort ${lock}`,
      cwd: shellDir,
      url: `http://127.0.0.1:${port.empty}`,
      env: { OD_GATEWAY_URL: `http://127.0.0.1:${port.emptyGateway}` },
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
