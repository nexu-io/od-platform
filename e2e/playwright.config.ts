/**
 * Browser tests of the shell (B2a).
 *
 * - `dev`: the Vite dev server (React StrictMode, styles injected as <style>), with the fake
 *   products in `e2e/composition.json` and the registry in `e2e/registry.json`.
 * - `preview`: the same, built for production and served by `vite preview`.
 * - `empty`: the built gateway serves the production shell with the repository's empty registry.
 * - `game-gateway`: the gateway serves the built shell with a Motion-only registry.
 *
 * Browser: Playwright's Chromium (`pnpm exec playwright install chromium`), or a Chrome given
 * by `OD_E2E_CHROME=/path/to/chrome`.
 */
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { chromePath, ci, tckOrigin, studioAddress } from "./env.ts";
import gameRegistry from "./game-redirect-registry.json" with { type: "json" };

const root = fileURLToPath(new URL("..", import.meta.url));
const shellDir = `${root}apps/shell`;
const out = `${root}e2e/.output`;
const port = {
  gateway: 18790,
  dev: 15180,
  preview: 15181,
  empty: 15182,
  game: 15184,
  fixture: 15185,
};
const gameUpstream = gameRegistry.products[0]!.serviceUrl;
const gatewayTests = /(?:empty|game-gateway|game-fixture|studio-site)\.spec/;

const gateway = (listen: number, registry: string, dist?: string) => ({
  command: `node apps/gateway/src/main.ts`,
  cwd: root,
  url: `http://127.0.0.1:${listen}/healthz`,
  env: {
    PORT: String(listen),
    OD_REGISTRY_PATH: `${root}${registry}`,
    ...(dist ? { OD_SHELL_DIR: dist } : {}),
  },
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
    { name: "dev", use: { baseURL: `http://127.0.0.1:${port.dev}` }, testIgnore: gatewayTests },
    {
      name: "preview",
      use: { baseURL: `http://127.0.0.1:${port.preview}` },
      testIgnore: [gatewayTests, /storage\.spec/],
    },
    { name: "empty", use: { baseURL: `http://127.0.0.1:${port.empty}` }, testMatch: /empty\.spec/ },
    {
      name: "game-gateway",
      use: { baseURL: `http://127.0.0.1:${port.game}` },
      testMatch: /(?:game-gateway|studio-site)\.spec/,
    },
    {
      name: "game-fixture",
      use: {
        baseURL: `http://127.0.0.1:${port.fixture}`,
        launchOptions: {
          ...(chromePath && { executablePath: chromePath }),
          ignoreDefaultArgs: ["--disable-popup-blocking"],
        },
      },
      testMatch: /game-fixture\.spec/,
    },
  ],
  webServer: [
    {
      command: "node scripts/studio-browser.ts",
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
      cwd: root,
      url: studioAddress + "/healthz",
      env: {
        PORT: new URL(studioAddress).port,
        OD_DEPLOYMENT_ENV: "prod",
        OD_PROD_FULL_SITE: "1",
        OD_PROD_MOTION_MOUNT: "1",
        OD_PROD_GAME_MOUNT: "1",
        OD_PROD_PROXY_CHAIN: "127.0.0.1/32",
        OD_STUDIO_SITE: JSON.stringify({
          origin: "https://studio.invalid",
          publicOrigin: "https://open-design.ai",
          proxyChain: "127.0.0.1/32",
        }),
      },
    },
    gateway(port.gateway, "e2e/registry.json"),
    {
      command: "node e2e/game-redirect-upstream.ts",
      cwd: root,
      url: `${gameUpstream}/healthz`,
      reuseExistingServer: false,
    },
    gateway(port.game, "e2e/game-redirect-registry.json", `${shellDir}/dist`),
    {
      ...gateway(port.fixture, "e2e/game-fixture-registry.json", `${shellDir}/dist`),
      command: "node apps/gateway/dist/main.mjs",
      env: {
        ...gateway(port.fixture, "e2e/game-fixture-registry.json", `${shellDir}/dist`).env,
        OD_DEPLOYMENT_ENV: "test",
        OD_SHELL_CSP_REPORT_ONLY: "1",
      },
    },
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
      env: { ...composed, VITE_OD_VIEW_PROBE: "1" },
      reuseExistingServer: false,
    },
    {
      command: `${vite} build --outDir ${out}/preview --emptyOutDir && ${vite} preview --outDir ${out}/preview --host 127.0.0.1 --port ${port.preview} --strictPort ${lock}`,
      cwd: shellDir,
      url: `http://127.0.0.1:${port.preview}`,
      env: { ...composed, VITE_OD_VIEW_PROBE: "" },
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: "node apps/gateway/dist/main.mjs",
      cwd: root,
      url: `http://127.0.0.1:${port.empty}/healthz`,
      env: {
        PORT: String(port.empty),
        OD_REGISTRY_PATH: `${root}registry/products.json`,
        OD_SHELL_DIR: `${shellDir}/dist`,
      },
      reuseExistingServer: false,
    },
  ],
});
