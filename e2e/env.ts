/**
 * Environment variables the browser tests read (Node side: the Playwright config): name, default
 * and meaning, in one place. This is the only e2e module that reads `process.env`
 * (od/no-process-env, exemption in `.oxlintrc.json`, reason in docs/harness.md).
 */

/**
 * `CI`: set by the CI service. On CI a focused test (`test.only`) fails the run and failures are
 * also reported as GitHub annotations. Unset locally.
 */
export const ci = Boolean(process.env.CI);

/**
 * `OD_E2E_CHROME`: the path of an installed Chrome to run the tests in. Unset, Playwright's own
 * Chromium (`pnpm exec playwright install chromium`).
 */
export const chromePath = process.env.OD_E2E_CHROME;

export const tckOrigin = "http://127.0.0.1:15183";

export const motionSmoke = {
  baseURL: process.env.OD_SMOKE_BASE_URL,
  shellDir: process.env.OD_SMOKE_SHELL_DIR,
  /** `OD_SMOKE_IMAGE`: composed gateway image to run locally when `OD_SMOKE_BASE_URL` is unset. */
  image: process.env.OD_SMOKE_IMAGE,
  projectId: process.env.OD_SMOKE_PROJECT_ID,
  storageState: process.env.OD_SMOKE_STORAGE_STATE,
  /** `OD_SMOKE_EXPORT_TIMEOUT_MS`: how long to wait for the server render. Unset, 120 s against `OD_SMOKE_BASE_URL` and 10 s locally. */
  exportTimeoutMs: Number(process.env.OD_SMOKE_EXPORT_TIMEOUT_MS) || undefined,
  mockProjectId: "00000000-0000-4000-8000-000000000001",
};
