import testConfig from "../../../registry/studio-test.json" with { type: "json" };
import { sameSiteRouter, studioVerifier } from "./studio-passthrough.ts";
import { TEST_APP_ARCHIVE_PREFIX } from "../../../registry/motion-delivery.ts";
import { studioLegacyTestOrigin, studioTestGateway } from "../../../registry/studio.ts";
import { overlay } from "../../../registry/game-test-overlay.ts";
import { readStudioSite, productionStudioRouter } from "./studio-settings.ts";
import { production } from "../../../registry/production-release.ts";
import {
  isDnsHostname,
  proxyRanges,
  parseCanonicalOrigin,
  isMotionMediaOrigin,
} from "./network-settings.ts";
import { DESIGN_MACHINE_ALLOWLIST_PATH } from "../../../registry/design-test-machine.ts";
import {
  STAGING_ENV,
  STAGING_REGION,
  STAGING_POINTER_TABLE,
  STAGING_POINTER_READER,
  STAGING_ARCHIVE_BUCKET,
  STAGING_ARCHIVE_READER,
  STAGING_APP_ARCHIVE_PREFIX,
} from "../../../registry/staging-release.ts";
import { RELEASE_DIGEST } from "../../../registry/release.ts";

/**
 * Environment variables the gateway reads: name, default and meaning, in one place. The rest of
 * the gateway imports the values from here; this is the only module that reads `process.env`
 * (od/no-process-env, exemption in `.oxlintrc.json`, reason in docs/harness.md).
 */

/**
 * `OD_REGISTRY_PATH`: the product registry file. Defaults to the repository's
 * `registry/products.json`.
 */
export const registryPath: string | URL =
  process.env.OD_REGISTRY_PATH ?? new URL("../../../registry/products.json", import.meta.url);

export const campaignsPath: string | URL =
  process.env.OD_CAMPAIGNS_PATH ?? new URL("../../../registry/campaigns.json", import.meta.url);

export const deployment = process.env.OD_DEPLOYMENT_ENV ?? "";

export const shellDir = process.env.OD_SHELL_DIR;
export const motionStore = process.env.OD_MOTION_STORE;
export const appStore = process.env.OD_APP_STORE;

function productionSettings() {
  const env = process.env;
  const enabled = env.OD_PROD_APP_DELIVERY;
  const token = env.AWS_WEB_IDENTITY_TOKEN_FILE;
  const auxiliaryRoles = [env.OD_PR_PREVIEW_ROLE_ARN, env.OD_FEATURE_DDB_READ_ROLE_ARN];
  if (
    env.OD_ASSET_ARCHIVE_BUCKET?.trim() === production.bucket ||
    [env.AWS_ROLE_ARN, env.OD_POINTER_DDB_READ_ROLE_ARN, ...auxiliaryRoles].some(
      (role) => role?.trim() === production.archiveReader,
    )
  )
    throw new Error("Invalid use of production app archive settings");
  if (enabled === undefined || enabled === "0") {
    if (
      env.OD_POINTER_DDB_TABLE?.trim() === production.table ||
      env.OD_POINTER_DDB_TABLE?.trim().endsWith("/" + production.table) ||
      env.OD_POINTER_DDB_READ_ROLE_ARN?.trim() === production.pointerReader ||
      (env.OD_DEPLOYMENT_ENV !== "prod" &&
        (env.AWS_ROLE_ARN?.trim() === production.shellReader ||
          env.OD_ASSET_ARCHIVE_BUCKET?.trim() === production.shellBucket))
    )
      throw new Error("Production readers require explicit production delivery");
    return;
  }
  if (
    enabled !== "1" ||
    env.OD_DEPLOYMENT_ENV !== "prod" ||
    env.OD_APP_ARCHIVE_PREFIX !== production.prefix ||
    env.OD_ASSET_ARCHIVE_BUCKET !== production.shellBucket ||
    env.OD_ASSET_ARCHIVE_REGION !== production.region ||
    env.AWS_ROLE_ARN !== production.shellReader ||
    !token?.startsWith("/") ||
    token.trim() !== token ||
    env.AWS_PROFILE !== undefined ||
    env.AWS_DEFAULT_PROFILE !== undefined ||
    env.OD_POINTER_DDB_ENABLED !== "1" ||
    env.OD_POINTER_DDB_TABLE !== production.table ||
    env.OD_POINTER_DDB_REGION !== production.region ||
    env.OD_POINTER_DDB_READ_ROLE_ARN !== production.pointerReader ||
    env.OD_APP_STORE !== undefined ||
    env.OD_MOTION_STORE !== undefined ||
    env.OD_FEATURE_DDB_TABLE?.trim() === production.table ||
    auxiliaryRoles.some(
      (role) =>
        role?.trim() === production.shellReader || role?.trim() === production.pointerReader,
    ) ||
    env.OD_OGSD_GAME_MOUNT === "1" ||
    env.OD_TRAFFIC_DRILL_ENABLED === "1" ||
    readGameSigning() ||
    !readReleaseId()
  )
    throw new Error("Invalid production delivery settings");
  return {
    table: production.table,
    region: production.region,
    roleArn: production.pointerReader,
    webIdentityTokenFile: token,
  };
}

export function readAppArchivePrefix() {
  if (productionSettings()) return production.prefix;
  const prefix = process.env.OD_APP_ARCHIVE_PREFIX;
  if (process.env.OD_DEPLOYMENT_ENV === STAGING_ENV) {
    if (prefix === undefined && process.env.OD_POINTER_DDB_ENABLED !== "1") return;
    if (
      prefix !== STAGING_APP_ARCHIVE_PREFIX ||
      process.env.OD_POINTER_DDB_ENABLED !== "1" ||
      process.env.OD_APP_STORE !== undefined ||
      !readArchiveSettings()
    )
      throw new Error("Staging app delivery requires the isolated archive and pointer reader");
    return prefix;
  }
  if (prefix === undefined) return;
  if (
    process.env.OD_DEPLOYMENT_ENV !== "test" ||
    prefix !== TEST_APP_ARCHIVE_PREFIX ||
    !/^refly-test-od-gateway-assets-[0-9]{12}$/.test(process.env.OD_ASSET_ARCHIVE_BUCKET ?? "") ||
    process.env.OD_ASSET_ARCHIVE_REGION !== "us-east-1" ||
    process.env.OD_APP_STORE
  )
    throw new Error("App artifact archive requires Test asset archive and no file store");
  return prefix;
}

export function readPreviewSettings() {
  const environment = process.env.OD_DEPLOYMENT_ENV;
  if (environment !== "test" && environment !== "gr-a") return;
  const path = process.env.OD_PR_PREVIEW_CONFIG?.trim();
  if (!path) return;
  const roleArn = process.env.OD_PR_PREVIEW_ROLE_ARN?.trim();
  const archiveRoleArn = process.env.AWS_ROLE_ARN?.trim();
  const pointerRoleArn = process.env.OD_POINTER_DDB_READ_ROLE_ARN?.trim();
  if (roleArn && (roleArn === archiveRoleArn || roleArn === pointerRoleArn)) {
    throw new Error("Preview role must differ from stable archive and pointer roles");
  }
  return {
    deployment: environment as "test" | "gr-a",
    path,
    roleArn,
    archiveBucket: process.env.OD_ASSET_ARCHIVE_BUCKET?.trim(),
    webIdentityTokenFile: process.env.AWS_WEB_IDENTITY_TOKEN_FILE?.trim(),
  };
}

export function readResponseHeaderHosts() {
  const value = process.env.OD_RESPONSE_HEADER_HOSTS?.trim();
  if (!value) return new Set<string>();
  const hosts = value.split(",").map((host) => host.trim().toLowerCase());
  if (!hosts.every(isDnsHostname))
    throw new Error("OD_RESPONSE_HEADER_HOSTS requires exact DNS hostnames");
  return new Set(hosts);
}

const DOCUMENT_HEADERS = [
  ["Content-Security-Policy", "OD_CSP", ""],
  [
    "Content-Security-Policy-Report-Only",
    "OD_CSP_REPORT_ONLY",
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client",
      "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
      "frame-src 'self' blob: https://accounts.google.com/gsi/ https://preview.open-design.ai https://play.open-design.app",
      "connect-src 'self' https://accounts.google.com/gsi/ http://127.0.0.1:* http://localhost:* https: wss: https://preview.open-design.ai",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https:",
      "font-src 'self' data: https:",
      "worker-src 'self' blob:",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  ],
  [
    "Permissions-Policy",
    "OD_PERMISSIONS_POLICY",
    'identity-credentials-get=(self "https://accounts.google.com")',
  ],
  ["Cross-Origin-Opener-Policy", "OD_CROSS_ORIGIN_OPENER_POLICY", "same-origin-allow-popups"],
  ["Referrer-Policy", "OD_REFERRER_POLICY", "strict-origin-when-cross-origin"],
  ["X-Content-Type-Options", "OD_CONTENT_TYPE_OPTIONS", "nosniff"],
] as const;

function readGameOrigin(name: "OD_GAME_MODEL_PREVIEW_ORIGIN" | "OD_GAME_STORAGE_ORIGIN") {
  const origin = process.env[name]?.trim();
  if (origin && !parseCanonicalOrigin(origin))
    throw new Error(name + " requires one canonical HTTPS DNS origin");
  return origin;
}

export function readShellHeaders() {
  const gameModelOrigin = readGameOrigin("OD_GAME_MODEL_PREVIEW_ORIGIN");
  const gameStorageOrigin = readGameOrigin("OD_GAME_STORAGE_ORIGIN");
  const report =
    process.env.OD_SHELL_CSP_REPORT_ONLY ??
    (process.env.OD_GAME_TEST_OVERLAY === "1" && !process.env.OD_CSP_REPORT_ONLY ? "1" : "0");
  if (report !== "0" && report !== "1") throw new Error("OD_SHELL_CSP_REPORT_ONLY must be 0 or 1");
  return {
    ...(gameModelOrigin && { gameModelOrigin }),
    ...(gameStorageOrigin && { gameStorageOrigin }),
    reportShellCsp: report === "1",
    preconnectOrigins: readPreconnectOrigins(),
    originAgentCluster: process.env.OD_ORIGIN_AGENT_CLUSTER === "1",
    documentHeaders: readDocumentHeaders(),
  };
}

function readDocumentHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, variable, fallback] of DOCUMENT_HEADERS) {
    const configuredValue = process.env[variable] ?? fallback;
    if (/[^\x20-\x7e]/.test(configuredValue)) {
      throw new Error(`${variable} must be printable ASCII on one line`);
    }
    const value = configuredValue.trim();
    if (value) headers[name] = value;
  }
  return headers;
}

function readPreconnectOrigins(): string[] {
  const value = process.env.OD_PRECONNECT_ORIGINS?.trim();
  if (!value) return [];

  return value.split(",").map((entry, index) => {
    const input = entry.trim();
    const message = `OD_PRECONNECT_ORIGINS entry ${index + 1} must be an HTTPS origin`;
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new Error(message);
    }
    if (url.protocol !== "https:" || !/^[a-z]+:\/\/[^/?#@\\\s]+\/?$/i.test(input)) {
      throw new Error(message);
    }
    return url.origin;
  });
}

export const observationEnv =
  deployment === "test" || (deployment === "prod" && process.env.OD_PROD_HTTP_OBSERVATION === "1")
    ? deployment
    : undefined;

export function readMetricsPort(port: number): number | undefined {
  if (!observationEnv || process.env.OD_METRICS_PORT === undefined) return;
  const value = process.env.OD_METRICS_PORT;
  const parsed = Number(value);
  if (/^[1-9][0-9]{0,4}$/u.test(value) && parsed <= 65_535 && parsed !== port) return parsed;
  throw new Error("OD_METRICS_PORT must be a valid port distinct from PORT");
}

/**
 * `PORT`: the port the gateway listens on, an integer from 1 to 65535 written in decimal.
 * Defaults to 8787 when unset. Any other value, an empty one included, is refused: this throws
 * with one line that says why, and `main.ts` prints it and exits before listening.
 */
export function readPort(): number {
  const value = process.env.PORT;
  if (value === undefined) return 8787;
  if (/^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65_535) return Number(value);
  throw new Error(`PORT must be an integer from 1 to 65535, got ${JSON.stringify(value)}`);
}

export function readHttpTimeouts() {
  const max = 2_147_483_647;
  // Both full-site ALBs retire idle connections after 3,600 seconds.
  const keepAliveTimeout = envInteger(
    "OD_HTTP_KEEP_ALIVE_TIMEOUT_MS",
    3_660_000,
    3_600_001,
    max - 10_000,
  );
  const headersTimeout = envInteger(
    "OD_HTTP_HEADERS_TIMEOUT_MS",
    keepAliveTimeout + 10_000,
    keepAliveTimeout + 1,
    max,
  );
  const requestTimeout = envInteger("OD_HTTP_REQUEST_TIMEOUT_MS", 0, 0, max);
  if (requestTimeout > 0 && requestTimeout < headersTimeout)
    throw new Error(
      "OD_HTTP_REQUEST_TIMEOUT_MS must be zero or at least OD_HTTP_HEADERS_TIMEOUT_MS",
    );
  return { keepAliveTimeout, headersTimeout, requestTimeout };
}

function readShutdownTimeout(): number {
  const value = process.env.OD_SHUTDOWN_TIMEOUT_MS;
  if (value === undefined) return 25_000;
  if (/^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= 2_147_483_647) return Number(value);
  throw new Error(
    `OD_SHUTDOWN_TIMEOUT_MS must be an integer from 1 to 2147483647, got ${JSON.stringify(value)}`,
  );
}

export function readShutdownSettings(fullSite = false) {
  if (
    fullSite &&
    process.env.OD_SHUTDOWN_DELAY_MS === undefined &&
    process.env.OD_SHUTDOWN_TIMEOUT_MS === undefined
  )
    return { delay: 10_000, timeout: 60_000 };
  const timeout = readShutdownTimeout();
  const value = process.env.OD_SHUTDOWN_DELAY_MS ?? "0";
  if (!/^(?:0|[1-9][0-9]{0,4})$/u.test(value))
    throw new Error("OD_SHUTDOWN_DELAY_MS must be a non-negative decimal integer");
  const delay = Number(value);
  // The chart reserves 15 seconds for preStop and 5 for exit within a 105-second grace period.
  if (delay > 0 && delay + timeout > 85_000)
    throw new Error("OD_SHUTDOWN_DELAY_MS plus OD_SHUTDOWN_TIMEOUT_MS must not exceed 85000");
  return { delay, timeout };
}

/** Optional archive bucket and its AWS region. EKS supplies the web identity settings. */
export function readArchiveSettings() {
  const prod = productionSettings();
  const bucket = process.env.OD_ASSET_ARCHIVE_BUCKET;
  const region = process.env.OD_ASSET_ARCHIVE_REGION;
  const roleArn = process.env.AWS_ROLE_ARN;
  const webIdentityTokenFile = process.env.AWS_WEB_IDENTITY_TOKEN_FILE;
  if (process.env.OD_DEPLOYMENT_ENV === STAGING_ENV) {
    if (
      bucket === undefined &&
      region === undefined &&
      (roleArn === undefined || roleArn === STAGING_ARCHIVE_READER) &&
      process.env.OD_APP_ARCHIVE_PREFIX === undefined &&
      process.env.OD_POINTER_DDB_ENABLED !== "1"
    )
      return;
    if (
      bucket !== STAGING_ARCHIVE_BUCKET ||
      region !== STAGING_REGION ||
      roleArn !== STAGING_ARCHIVE_READER ||
      !webIdentityTokenFile?.trim() ||
      webIdentityTokenFile !== webIdentityTokenFile.trim() ||
      process.env.AWS_PROFILE !== undefined ||
      [
        process.env.OD_POINTER_DDB_READ_ROLE_ARN,
        process.env.OD_PR_PREVIEW_ROLE_ARN,
        process.env.OD_FEATURE_DDB_READ_ROLE_ARN,
      ].some((role) => role?.trim() === roleArn)
    )
      throw new Error("Invalid staging archive reader settings");
  }
  if (
    process.env.OD_DEPLOYMENT_ENV !== STAGING_ENV &&
    (bucket === STAGING_ARCHIVE_BUCKET || roleArn === STAGING_ARCHIVE_READER)
  )
    throw new Error("Staging archive reader requires staging deployment");
  if (!bucket) return;
  if (!region || !roleArn || !webIdentityTokenFile) {
    throw new Error("OD_ASSET_ARCHIVE_BUCKET requires OD_ASSET_ARCHIVE_REGION and IRSA");
  }
  return {
    bucket,
    region,
    roleArn,
    webIdentityTokenFile,
    ...(prod && { appArchive: { bucket: production.bucket, roleArn: production.archiveReader } }),
    concurrencyLimit: envInteger("OD_ASSET_ARCHIVE_CONCURRENCY", 16, 1, 256),
    queueLimit: envInteger("OD_ASSET_ARCHIVE_QUEUE_LIMIT", 64, 0, 1024),
    queueTimeoutMs: envInteger("OD_ASSET_ARCHIVE_QUEUE_TIMEOUT_MS", 10_000, 1, 60_000),
    readTimeoutMs: envInteger("OD_ASSET_ARCHIVE_READ_TIMEOUT_MS", 5_000, 1, 60_000),
  };
}

function envInteger(name: string, fallback: number, min: number, max: number) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const number = Number(value);
  if (/^(0|[1-9][0-9]*)$/.test(value) && number >= min && number <= max) return number;
  throw new Error(`${name} must be an integer from ${min} to ${max}`);
}

/** Optional image digest from the deployment's image reference. */
export function readReleaseId() {
  const digest = process.env.OD_RELEASE_DIGEST;
  if (digest && !RELEASE_DIGEST.test(digest))
    throw new Error("OD_RELEASE_DIGEST must be a sha256 image digest");
  return digest || undefined;
}

export function readPointerSettings() {
  const prod = productionSettings();
  if (prod) return prod;
  const enabled = process.env.OD_POINTER_DDB_ENABLED;
  if (enabled === undefined || enabled === "0") return;
  if (enabled !== "1") throw new Error("OD_POINTER_DDB_ENABLED must be 0 or 1");
  const table = process.env.OD_POINTER_DDB_TABLE?.trim();
  const region = process.env.OD_POINTER_DDB_REGION?.trim();
  const roleArn = process.env.OD_POINTER_DDB_READ_ROLE_ARN?.trim();
  const webIdentityTokenFile = process.env.AWS_WEB_IDENTITY_TOKEN_FILE?.trim();
  const profile = process.env.AWS_PROFILE?.trim();
  if (process.env.OD_DEPLOYMENT_ENV === STAGING_ENV) {
    if (
      process.env.OD_POINTER_DDB_TABLE !== STAGING_POINTER_TABLE ||
      process.env.OD_POINTER_DDB_REGION !== STAGING_REGION ||
      process.env.OD_POINTER_DDB_READ_ROLE_ARN !== STAGING_POINTER_READER ||
      !webIdentityTokenFile ||
      process.env.AWS_PROFILE !== undefined ||
      table === process.env.OD_FEATURE_DDB_TABLE?.trim() ||
      [process.env.OD_FEATURE_DDB_READ_ROLE_ARN, process.env.OD_PR_PREVIEW_ROLE_ARN].some(
        (role) => role?.trim() === roleArn,
      ) ||
      !readAppArchivePrefix()
    )
      throw new Error("Invalid staging pointer reader settings");
    return {
      table: STAGING_POINTER_TABLE,
      region: STAGING_REGION,
      roleArn: STAGING_POINTER_READER,
      webIdentityTokenFile,
    };
  }
  if (table === STAGING_POINTER_TABLE || roleArn === STAGING_POINTER_READER)
    throw new Error("Staging pointer reader requires staging deployment");
  if (process.env.OD_DEPLOYMENT_ENV !== "test" || !table || !region) {
    throw new Error("DynamoDB pointers require test deployment, table and region");
  }
  if (
    table === process.env.OD_FEATURE_DDB_TABLE?.trim() ||
    (roleArn && roleArn === process.env.OD_FEATURE_DDB_READ_ROLE_ARN?.trim())
  )
    throw new Error("Release pointers must use a separate table and reader from feature flags");
  if (roleArn && roleArn === process.env.AWS_ROLE_ARN?.trim()) {
    throw new Error("DynamoDB pointer reader role must differ from AWS_ROLE_ARN");
  }
  if (roleArn && webIdentityTokenFile) return { table, region, roleArn, webIdentityTokenFile };
  if (roleArn || webIdentityTokenFile || !profile || process.env.AWS_ROLE_ARN?.trim()) {
    throw new Error("DynamoDB pointers require dedicated IRSA or an explicit local AWS_PROFILE");
  }
  return { table, region, profile };
}

export function readFeatureSettings() {
  const enabled = process.env.OD_FEATURE_DDB_ENABLED;
  if (process.env.OD_DEPLOYMENT_ENV !== "test" || enabled === undefined || enabled === "0") return;
  const table = process.env.OD_FEATURE_DDB_TABLE?.trim();
  const region = process.env.OD_FEATURE_DDB_REGION?.trim();
  const roleArn = process.env.OD_FEATURE_DDB_READ_ROLE_ARN?.trim();
  const webIdentityTokenFile = process.env.AWS_WEB_IDENTITY_TOKEN_FILE?.trim();
  if (
    enabled !== "1" ||
    table !== "refly-test-od-feature-flags" ||
    region !== "us-east-1" ||
    !roleArn ||
    !/^arn:aws:iam::[0-9]{12}:role\/refly-test-od-feature-flags-reader$/.test(roleArn) ||
    !webIdentityTokenFile ||
    [
      process.env.AWS_ROLE_ARN,
      process.env.OD_PR_PREVIEW_ROLE_ARN,
      process.env.OD_POINTER_DDB_READ_ROLE_ARN,
    ].some((role) => role?.trim() === roleArn)
  )
    throw new Error("Invalid Test feature reader settings");
  return { table, region, roleArn, webIdentityTokenFile };
}

export function readVisitorConsentSettings() {
  if (process.env.OD_VISITOR_CONSENT_ENABLED !== "1") return;
  const origin = process.env.OD_VISITOR_CONSENT_ORIGIN;
  const gate = process.env.OD_VISITOR_CONSENT_GATE;
  if (origin && gate) return { origin, gate };
}

export const testTrafficDrillRequested =
  deployment === "test" && process.env.OD_TRAFFIC_DRILL_ENABLED === "1";

export function readTrafficDrillSettings() {
  if (!testTrafficDrillRequested || process.env.OD_METRICS_PORT !== "8080") return;
  const writer = process.env.OD_TRAFFIC_DRILL_WRITER_PASSWORD;
  const grant = process.env.OD_TRAFFIC_DRILL_GRANT_PASSWORD;
  const authority = process.env.OD_TRAFFIC_DRILL_AUTHORITY_PASSWORD;
  const ca = process.env.OD_TRAFFIC_DRILL_CA;
  if (
    !writer ||
    !grant ||
    !authority ||
    !ca ||
    ![writer, grant, authority].every((value) => /^[a-f0-9]{64}$/u.test(value)) ||
    new Set([writer, grant, authority]).size !== 3 ||
    !ca.startsWith("-----BEGIN CERTIFICATE-----") ||
    ca.length > 8192
  )
    return;
  return { writer, grant, authority, ca };
}

export function readDesignTestSettings() {
  const issuer = process.env.OD_DESIGN_TEST_ACCESS_ISSUER?.trim();
  const audience = process.env.OD_DESIGN_TEST_ACCESS_AUDIENCE?.trim();
  if (!issuer && !audience) return;
  if (
    process.env.OD_DEPLOYMENT_ENV !== "test" ||
    !issuer ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/u.test(issuer) ||
    !audience ||
    !/^[a-f0-9]{64}$/u.test(audience)
  )
    throw new Error("Invalid fixed Test Design Access settings");
  return { issuer, audience };
}

/** Optional fixed Test Design machine allowlist projection; unset outside its opt-in. */
export function readDesignMachineSetting(
  targetEnv: string | undefined,
  designEnabled: boolean,
  value = process.env.OD_DESIGN_TEST_MACHINE_ALLOWLIST_PATH,
) {
  if (!value) return;
  if (targetEnv !== "test" || !designEnabled || value !== DESIGN_MACHINE_ALLOWLIST_PATH)
    throw new Error("Invalid fixed Test Design machine configuration");
  return value;
}

export function readStatisticsConsentSettings() {
  const enabled = process.env.OD_STATISTICS_CONSENT_ENABLED;
  if (process.env.OD_DEPLOYMENT_ENV !== "test" || enabled === undefined || enabled === "0") return;
  const roleArn = process.env.OD_STATISTICS_CONSENT_ROLE_ARN;
  const webIdentityTokenFile = process.env.AWS_WEB_IDENTITY_TOKEN_FILE;
  const configFile = process.env.OD_STATISTICS_CONSENT_CONFIG_FILE;
  const issuer = process.env.OD_STATISTICS_CONSENT_ACCESS_ISSUER;
  const audience = process.env.OD_STATISTICS_CONSENT_ACCESS_AUDIENCE;
  if (
    enabled !== "1" ||
    !roleArn ||
    !/^arn:aws:iam::[0-9]{12}:role\/refly-test-od-statistics-consent$/u.test(roleArn) ||
    !webIdentityTokenFile?.trim() ||
    webIdentityTokenFile.trim() !== webIdentityTokenFile ||
    !configFile ||
    !configFile.startsWith("/") ||
    !issuer ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/u.test(issuer) ||
    !audience ||
    !/^[a-f0-9]{64}$/u.test(audience) ||
    audience === process.env.OD_DESIGN_TEST_ACCESS_AUDIENCE?.trim() ||
    [
      process.env.AWS_ROLE_ARN,
      process.env.OD_POINTER_DDB_READ_ROLE_ARN,
      process.env.OD_FEATURE_DDB_READ_ROLE_ARN,
      process.env.OD_PR_PREVIEW_ROLE_ARN,
    ].some((role) => role?.trim() === roleArn)
  )
    throw new Error("Invalid Test statistics consent settings");
  return { roleArn, webIdentityTokenFile, configFile, issuer, audience };
}

export function readGameCloudflare() {
  const ranges = process.env.OD_GAME_MOUNT_CLOUDFLARE_CIDRS?.trim();
  return ranges ? proxyRanges("OD_GAME_MOUNT_CLOUDFLARE_CIDRS", ranges) : undefined;
}

export function readGameSigning() {
  const settings = Object.keys(process.env).filter((name) => name.startsWith("OD_GAME_SIGNING_"));
  if (!settings.length) return;
  if (settings.length !== 4) throw new Error("Invalid Game signing settings");
  return {
    path: process.env.OD_GAME_SIGNING_KEY_PATH,
    kid: process.env.OD_GAME_SIGNING_KID,
    start: process.env.OD_GAME_SIGNING_START,
    end: process.env.OD_GAME_SIGNING_END,
  };
}

export function readMotionMount() {
  // @temporary ogsd-game-mount
  const cover = process.env.OD_GAME_TEST_OVERLAY;
  if (cover !== undefined && cover !== "0" && cover !== "1")
    throw new Error("OD_GAME_TEST_OVERLAY must be 0 or 1");
  const enabled = process.env.OD_OGSD_GAME_MOUNT;
  if (enabled !== undefined && enabled !== "0" && enabled !== "1")
    throw new Error("OD_OGSD_GAME_MOUNT must be 0 or 1");
  if (
    enabled === "1" &&
    (!process.env.OD_GAME_FULL_SITE_URL ||
      process.env.OD_GAME_FULL_SITE_URL !== process.env.OD_GAME_SERVICE_URL)
  )
    throw new Error("OGSD Game requires matching full-site and Game services");
  const mountBase = process.env.OD_MOUNT_BASE;
  const servicePrefix = process.env.OD_SERVICE_PREFIX;
  const shellAssetPrefix = process.env.OD_SHELL_ASSET_PREFIX;
  const exitOrigin = process.env.OD_EXIT_ORIGIN;
  const gameService = process.env.OD_GAME_SERVICE_URL;
  if (cover === "1") {
    if (
      process.env.OD_DEPLOYMENT_ENV !== "test" ||
      enabled === "1" ||
      exitOrigin !== overlay.origin ||
      gameService !== overlay.service ||
      process.env.OD_GAME_FULL_SITE_URL !== gameService ||
      process.env.OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS !== undefined ||
      process.env.OD_PR_PREVIEW_CONFIG ||
      process.env.OD_APP_ARCHIVE_PREFIX !== TEST_APP_ARCHIVE_PREFIX ||
      process.env.OD_POINTER_DDB_ENABLED !== "1"
    )
      throw new Error("Invalid shared Test overlay");
  } else if (exitOrigin === overlay.origin) throw new Error("Shared Test overlay disabled");
  if (![mountBase, servicePrefix, shellAssetPrefix, exitOrigin, gameService].some(Boolean)) return;
  if (
    mountBase !== "/motion" ||
    servicePrefix !== "/motion/_svc" ||
    shellAssetPrefix !== "/motion/_shell" ||
    !exitOrigin ||
    !exitOrigin.startsWith("https://") ||
    URL.parse(exitOrigin)?.origin !== exitOrigin
  )
    throw new Error("Motion mount requires all three Motion paths and an HTTPS exit origin");
  if (
    !gameService ||
    !/^https?:\/\//u.test(gameService) ||
    URL.parse(gameService)?.origin !== gameService
  )
    throw new Error("OD_GAME_SERVICE_URL must be an internal HTTP(S) origin");
  return {
    mountBase,
    servicePrefix,
    shellAssetPrefix,
    exitOrigin,
    gameService,
    ...((enabled === "1" || cover === "1") && { ogsdGame: true }),
    ...(cover === "1" && { testOverlay: true, motionMediaOrigins: [overlay.motionStorage] }),
  };
}

export function readMotionEditorPreload(): "mount" | "core" {
  const budget = process.env.OD_MOTION_EDITOR_PRELOAD || "core";
  if (budget === "mount" || budget === "core") return budget;
  throw new Error("OD_MOTION_EDITOR_PRELOAD must be mount or core");
}

export function readGameFullSite(mount: ReturnType<typeof readMotionMount>) {
  const origin = process.env.OD_GAME_FULL_SITE_URL;
  if (!origin) return;
  const upstream = URL.parse(origin);
  if (
    !mount ||
    !upstream ||
    !["http:", "https:"].includes(upstream.protocol) ||
    upstream.origin !== origin ||
    upstream.hostname.replace(/\.+$/u, "") ===
      new URL(mount.exitOrigin).hostname.replace(/\.+$/u, "")
  )
    throw new Error("OD_GAME_FULL_SITE_URL requires a Motion mount and an internal HTTP(S) origin");
  return {
    upstream,
    mount,
    trusted: {
      ingress: mount.testOverlay
        ? undefined
        : proxyRanges(
            "OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS",
            process.env.OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS,
          ),
      alb: proxyRanges("OD_GAME_FULL_SITE_ALB_CIDRS", process.env.OD_GAME_FULL_SITE_ALB_CIDRS),
      cloudflare: proxyRanges(
        "OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS",
        process.env.OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS,
      ),
    },
  };
}

export function readProductionSite() {
  const env = process.env;
  const { OD_PROD_FULL_SITE, OD_PROD_MOTION_MOUNT, OD_PROD_GAME_MOUNT, OD_PROD_PROXY_CHAIN } = env;
  const flags = [OD_PROD_FULL_SITE, OD_PROD_MOTION_MOUNT, OD_PROD_GAME_MOUNT];
  const test = env.OD_TEST_SITE_HOST !== undefined;
  const accountRollout = env.OD_ACCOUNT_ROLLOUT === "1";
  if (
    (env.OD_ACCOUNT_ROLLOUT !== undefined && !accountRollout && env.OD_ACCOUNT_ROLLOUT !== "0") ||
    (accountRollout &&
      (flags.every((flag) => flag === undefined) || (!test && env.OD_PROD_APP_DELIVERY !== "1")))
  )
    throw new Error("OD_ACCOUNT_ROLLOUT requires 0 or 1 and a configured delivery site");
  const studio = readStudioSite(test, env.OD_STUDIO_SITE, env.OD_TEST_SITE_HOST, studioGateway);
  if ((env.OD_STUDIO_SAME_SITE_ENABLED ?? "0") !== (studioGateway ? "1" : "0"))
    throw new Error("Invalid OD_STUDIO_SAME_SITE_ENABLED for gateway build");
  const forwardOnly =
    OD_PROD_FULL_SITE === "1" && OD_PROD_MOTION_MOUNT === "0" && OD_PROD_GAME_MOUNT === "0";
  if (
    studioGateway &&
    (!forwardOnly ||
      env.OD_ACCOUNT_ROLLOUT !== "0" ||
      (env.OD_PROD_APP_DELIVERY ?? "0") !== "0" ||
      env.OD_GAME_TEST_OVERLAY === "1" ||
      env.OD_OGSD_GAME_MOUNT === "1" ||
      env.OD_STUDIO_ROUTER_SIGNING_KEY !== undefined ||
      env.OD_APP_ARCHIVE_PREFIX !== undefined ||
      env.OD_APP_STORE !== undefined ||
      env.OD_MOTION_STORE !== undefined ||
      Object.keys(env).some((key) =>
        /^OD_(?:POINTER_DDB_|TEST_|PR_PREVIEW_|GAME_SIGNING_)/u.test(key),
      ))
  )
    throw new Error("Invalid production Studio gateway settings");
  const router = studioGateway
    ? productionStudioRouter(studio, OD_PROD_PROXY_CHAIN, env.OD_STUDIO_SAME_SITE_SIGNING_KEY)
    : undefined;
  const sm = studio && test && env.OD_TEST_SITE_HOST === new URL(studioTestGateway).host;
  const passthrough = sm && forwardOnly;
  if (
    test &&
    (env.OD_DEPLOYMENT_ENV !== "test" ||
      (!sm && env.OD_TEST_SITE_HOST !== new URL(overlay.origin).host) ||
      (sm && studio.publicOrigin === studioLegacyTestOrigin) ||
      (studio && !sm && studio.publicOrigin !== studioLegacyTestOrigin) ||
      flags.includes(undefined) ||
      !OD_PROD_PROXY_CHAIN ||
      env.OD_GAME_TEST_OVERLAY === "1" ||
      env.OD_OGSD_GAME_MOUNT === "1" ||
      env.OD_PR_PREVIEW_CONFIG ||
      env.OD_PROD_APP_DELIVERY === "1" ||
      env.OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS !== undefined ||
      env.OD_GAME_FULL_SITE_ALB_CIDRS !== undefined ||
      env.OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS !== undefined ||
      (passthrough
        ? accountRollout ||
          env.OD_APP_ARCHIVE_PREFIX !== undefined ||
          Object.keys(env).some((key) => key.startsWith("OD_POINTER_DDB_"))
        : env.OD_APP_ARCHIVE_PREFIX !== TEST_APP_ARCHIVE_PREFIX ||
          env.OD_POINTER_DDB_ENABLED !== "1" ||
          env.OD_POINTER_DDB_TABLE !== "refly-test-od-release-pointers" ||
          env.OD_POINTER_DDB_REGION !== "us-east-1") ||
      env.OD_MOTION_STORE !== undefined ||
      env.OD_APP_STORE !== undefined ||
      readGameSigning())
  )
    throw new Error("Invalid Test site settings");
  if (studio && !flags.includes("1")) throw new Error("OD_STUDIO_SITE requires site routing");
  if (flags.every((value) => value === undefined)) return;
  if (
    flags.every((value) => value === undefined || value === "0") &&
    !OD_PROD_PROXY_CHAIN &&
    process.env.OD_PROD_APP_DELIVERY !== "1"
  )
    return;
  if (flags.some((value) => value !== undefined && value !== "0" && value !== "1"))
    throw new Error("Production site switches must be 0 or 1");
  if (
    (!test && process.env.OD_DEPLOYMENT_ENV !== "prod") ||
    readMotionMount() ||
    process.env.OD_GAME_FULL_SITE_URL
  )
    throw new Error("Production routing requires prod without lane settings");
  const motion = OD_PROD_MOTION_MOUNT === "1";
  const game = OD_PROD_GAME_MOUNT === "1";
  const forward = OD_PROD_FULL_SITE === "1";
  const chain = OD_PROD_PROXY_CHAIN ? OD_PROD_PROXY_CHAIN.split(";") : [];
  if ((test || motion || game || forward) && (!chain.length || chain.length > 8))
    throw new Error("OD_PROD_PROXY_CHAIN requires one CIDR list per trusted proxy");
  const media = env.OD_MOTION_MEDIA_ORIGINS?.split(",").map((value) => value.trim());
  return {
    ...(studio && { studio }),
    ...(router && { studioPassthrough: router.verify, sameSiteRouter: router }),
    ...(passthrough && {
      studioPassthrough: studioVerifier(env.OD_STUDIO_ROUTER_SIGNING_KEY),
      ...(allowSameSite &&
        !studioGateway && {
          sameSiteRouter: sameSiteRouter(
            env.OD_STUDIO_SAME_SITE_SIGNING_KEY,
            testConfig.sameSiteOrigin,
            env.OD_STUDIO_ROUTER_SIGNING_KEY,
          ),
        }),
    }),
    ...(sm && { testTarget: "sm" as const }),
    ...(!test &&
      motion &&
      media?.every(isMotionMediaOrigin) && {
        motionMediaOrigins: media,
      }),
    ...(test && { test: true as const }),
    ...(accountRollout && { accountRollout: true as const }),
    motion,
    game,
    forward,
    trusted: chain.map((ranges) => proxyRanges("OD_PROD_PROXY_CHAIN", ranges)),
  };
}

declare const OD_STUDIO_ONLY: boolean;
export const studioGateway =
  typeof OD_STUDIO_ONLY === "undefined" ? process.env.OD_STUDIO_GATEWAY === "1" : OD_STUDIO_ONLY;
declare const OD_INCLUDE_SAME_SITE: boolean;
export const allowSameSite =
  typeof OD_INCLUDE_SAME_SITE === "undefined"
    ? studioGateway ||
      process.env.OD_PROD_REMOTE_HOST !== "1" ||
      process.env.OD_SM_TEST_GATEWAY === "1"
    : OD_INCLUDE_SAME_SITE;
