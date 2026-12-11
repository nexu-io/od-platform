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

export const releaseConsistency = {
  images: [process.env.OD_RELEASE_TEST_IMAGE_A, process.env.OD_RELEASE_TEST_IMAGE_B],
  digests: [process.env.OD_RELEASE_TEST_DIGEST_A, process.env.OD_RELEASE_TEST_DIGEST_B],
};

export function localArchiveEnv(endpoint: string, bucket: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    AWS_ACCESS_KEY_ID: "test",
    AWS_SECRET_ACCESS_KEY: "test",
    AWS_CONFIG_FILE: "/dev/null",
    AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
    AWS_ENDPOINT_URL_S3: endpoint,
    AWS_DEFAULT_REGION: "us-east-1",
    OD_ASSET_ARCHIVE_BUCKET: bucket,
    OD_ASSET_ARCHIVE_REGION: "us-east-1",
  };
}

export const perfGatewaySocket = process.env.OD_PERF_GATEWAY_SOCKET;

export const publicParity = process.env.OD_PUBLIC_PARITY === "1";

export const tckOrigin = "http://127.0.0.1:15183";

export const motionSmoke = {
  baseURL: process.env.OD_SMOKE_BASE_URL,
  shellDir: process.env.OD_SMOKE_SHELL_DIR,
  viewProbe: process.env.OD_SMOKE_VIEW_PROBE === "1",
  registryPath: process.env.OD_SMOKE_REGISTRY_PATH,
  motionStore: process.env.OD_MOTION_STORE,
  /** `OD_SMOKE_IMAGE`: composed gateway image to run locally when `OD_SMOKE_BASE_URL` is unset. */
  image: process.env.OD_SMOKE_IMAGE,
  projectId: process.env.OD_SMOKE_PROJECT_ID,
  /** `OD_SMOKE_REQUIRE_CAPABILITY`: selects the refusal smoke for an artifact built with this requirement. */
  requiredCapability: process.env.OD_SMOKE_REQUIRE_CAPABILITY,
  /** `OD_SMOKE_COMPATIBILITY`: the matrix combines artifacts with different manifest support. */
  compatibility: process.env.OD_SMOKE_COMPATIBILITY === "1",
  storageState: process.env.OD_SMOKE_STORAGE_STATE,
  mockProjectId: "00000000-0000-4000-8000-000000000001",
};

export const visualRegression = {
  output: process.env.OD_VISUAL_OUT ?? "playwright-report/visual",
  lane: process.env.OD_VISUAL_LANE ?? "https://gr-a.powerformer.net",
  auth: process.env.OD_VISUAL_AUTH,
  legacyOrigin: process.env.OD_VISUAL_LEGACY_ORIGIN,
  legacyAuth: process.env.OD_VISUAL_LEGACY_AUTH,
  dpr: Number(process.env.OD_VISUAL_DPR ?? "1"),
  maxDiff: process.env.OD_VISUAL_MAX_DIFF,
  laneProjects: {
    empty: process.env.OD_VISUAL_LANE_EMPTY,
    content: process.env.OD_VISUAL_LANE_CONTENT,
  },
  legacyProjects: {
    empty: process.env.OD_VISUAL_LEGACY_EMPTY,
    content: process.env.OD_VISUAL_LEGACY_CONTENT,
  },
};

export const rehearsal = {
  baseURL: process.env.OD_REHEARSAL_BASE_URL,
  accessState: process.env.OD_REHEARSAL_ACCESS_STATE,
  projectId: process.env.OD_REHEARSAL_PROJECT_ID,
  strict: process.env.OD_REHEARSAL_STRICT === "1",
  trackingRunId: process.env.OD_REHEARSAL_TRACKING_RUN_ID,
  trackingEnv: process.env.OD_REHEARSAL_TRACKING_ENV,
  digest: process.env.OD_REHEARSAL_DIGEST,
  phase: process.env.OD_REHEARSAL_PHASE ?? "split",
  archiveManifest: process.env.OD_REHEARSAL_ARCHIVE_MANIFEST,
  archiveAsset: process.env.OD_REHEARSAL_ARCHIVE_ASSET,
  originURL: process.env.OD_REHEARSAL_ORIGIN_URL,
  splitSignal: process.env.OD_REHEARSAL_SPLIT_SIGNAL,
  cutbackSignal: process.env.OD_REHEARSAL_CUTBACK_SIGNAL,
  trackingReadback: process.env.OD_REHEARSAL_TRACKING_READBACK,
  authState: process.env.OD_REHEARSAL_AUTH_STATE,
  mcpSessionFile: process.env.OD_REHEARSAL_MCP_SESSION_FILE,
  qaFixtures: process.env.OD_REHEARSAL_QA_FIXTURES,
  gameMode: process.env.OD_REHEARSAL_GAME_MODE,
  gameDeepLink: process.env.OD_REHEARSAL_GAME_DEEP_LINK,
  gameReadySelector: process.env.OD_REHEARSAL_GAME_READY_SELECTOR,
};

/** Operator-only fixed Test machine acceptance; credentials arrive by protected stdin, never env. */
export const designMachineAcceptance = {
  release: process.env.OD_EXPECTED_DESIGN_RELEASE,
  output: process.env.OD_ACCEPTANCE_OUTPUT,
  debugging: Boolean(process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG),
};
