// Environment variables the repository scripts read: name, default and meaning, in one place.
// This is the only script module that reads `process.env` (od/no-process-env, exemption in
// `.oxlintrc.json`, reason in docs/harness.md).

/** `npm_execpath`: the pnpm CLI that started the current `pnpm <script>` run (set by pnpm). */
export const npmExecPath = process.env.npm_execpath;

/** `OD_KEEP_SMOKE=1` keeps the temporary directory of `pnpm contract:pack` after a pass. */
export const keepSmoke = process.env.OD_KEEP_SMOKE === "1";

export function compositionEnv(file: string, maps?: string, symbols?: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    OD_COMPOSE: file,
    OD_MOTION_PACKAGE_MAPS: maps,
    OD_SYMBOLS_DIR: symbols,
  };
}

export function devRuntimeShellEnv(): NodeJS.ProcessEnv {
  return { ...compositionEnv(""), VITE_OD_DEV_RUNTIME: "1" };
}

/** The CI asset archive destination. Required by the standalone upload command. */
export const assetArchiveBucket = process.env.OD_ASSET_ARCHIVE_BUCKET;
export const assetArchiveRegion = process.env.OD_ASSET_ARCHIVE_REGION;

export const harnessBaseRef = process.env.HARNESS_BASE_REF;
export const runningInCi = process.env.CI === "true" || process.env.CI === "1";
export const githubStepSummary = process.env.GITHUB_STEP_SUMMARY;

export function missingSentryConfig() {
  return Object.entries({
    SENTRY_ORG: process.env.SENTRY_ORG,
    SENTRY_PROJECT: process.env.SENTRY_PROJECT,
    SENTRY_AUTH_TOKEN: process.env.SENTRY_AUTH_TOKEN,
  })
    .filter(([, value]) => !value)
    .map(([name]) => name);
}

export function symbolToolEnv(tool: "aws" | "sentry" | "archive"): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        (tool === "aws" || !key.startsWith("AWS_")) &&
        (tool === "sentry" || !key.startsWith("SENTRY_")) &&
        !key.startsWith("ACTIONS_ID_TOKEN_") &&
        key !== "GITHUB_TOKEN" &&
        key !== "GH_TOKEN",
    ),
  );
  if (tool === "aws") env.AWS_MAX_ATTEMPTS = "2";
  return env;
}

export function motionContinuityAccess() {
  const id = process.env.OD_MOTION_CONTINUITY_ACCESS_CLIENT_ID;
  const secret = process.env.OD_MOTION_CONTINUITY_ACCESS_CLIENT_SECRET;
  if (Boolean(id) !== Boolean(secret))
    throw new Error("Both machine Access credentials are required");
  return id && secret ? { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret } : {};
}

export function hasStagingPublisherSession() {
  return Boolean(
    process.env.AWS_ACCESS_KEY_ID &&
    process.env.AWS_SECRET_ACCESS_KEY &&
    process.env.AWS_SESSION_TOKEN &&
    process.env.AWS_PROFILE === undefined &&
    process.env.AWS_DEFAULT_PROFILE === undefined,
  );
}

export function releaseBuild(version: string) {
  const entries = process.env.OD_RELEASE_BUILDS?.split(",") ?? [];
  const builds =
    entries.length === 1 && !entries[0]?.includes("=")
      ? entries
      : entries
          .filter((entry) => entry.startsWith(version + "="))
          .map((entry) => entry.slice(version.length + 1));
  const match = /^([a-f0-9]{40}):([1-9][0-9]{0,14})\.([1-9][0-9]{0,8})$/.exec(builds[0] ?? "");
  if (builds.length === 1 && match) return { sha: match[1]!, run: match[2]!, attempt: match[3]! };
}
