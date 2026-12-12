import { readFileSync } from "node:fs";
import { judgeIdentity, readLedger, type Identity } from "./lib/release-identity.ts";

function binding(
  bindingRef: string,
  issuer: string,
  workflow: string,
  job: string,
  env: string,
  resource: string,
  purpose: string,
): Identity {
  return {
    bindingRef,
    versionRef: null,
    issuer,
    owner: null,
    backupOwner: null,
    purpose,
    repo: "nexu-io/od-platform",
    workflow,
    job,
    env,
    resource,
    actions: null,
    audience: null,
    consumer: workflow + "/" + job,
    issuedAt: null,
    expiresAt: null,
    rotateBy: null,
    lastUsedAt: null,
    state: "unverified",
    checkedAt: null,
    evidenceRef: "repo:.github/workflows/" + workflow,
  };
}

const fixed = "ORBIT_OD_PLATFORM_GATEWAY_BUILD_TOKEN";
const gateway = "gateway-release.yml";
const entries = [
  binding(
    fixed,
    "Orbit",
    gateway,
    "register-fixed-test",
    "orbit-test",
    "ORBIT_OD_PLATFORM_GATEWAY_APP_ID",
    "register-and-publish-test",
  ),
  binding(
    fixed,
    "Orbit",
    "publish-gateway-image.yml",
    "register-bootstrap",
    "orbit-test",
    "ORBIT_OD_PLATFORM_GATEWAY_APP_ID",
    "register-bootstrap",
  ),
  binding(
    "ORBIT_OD_GRA_BUILD_TOKEN",
    "Orbit",
    gateway,
    "register",
    "orbit-test",
    "ORBIT_OD_GRA_APP_ID",
    "register",
  ),
  binding(
    "ORBIT_OD_STAGING_GATEWAY_BUILD_TOKEN",
    "Orbit",
    "publish-staging-release.yml",
    "publish",
    "od-staging-publish",
    "ORBIT_OD_STAGING_GATEWAY_APP_ID",
    "register",
  ),
  binding(
    "OD_DESIGN_TEST_ORBIT_BUILD_TOKEN",
    "Orbit",
    "publish-design-test-artifacts.yml",
    "publish",
    "orbit-test-design",
    "OD_DESIGN_TEST_ORBIT_APP_ID",
    "register",
  ),
  binding(
    "SENTRY_AUTH_TOKEN",
    "Sentry",
    gateway,
    "publish",
    "main",
    "SENTRY_PROJECT",
    "upload-symbols",
  ),
];

export const platformLedger = { schema: "release-identity.v1", entries };

if (import.meta.main) {
  if (process.argv[2] === "--inventory") {
    console.log(JSON.stringify(platformLedger));
  } else {
    try {
      const { ledger, expected, operationEnd } = JSON.parse(readFileSync(0, "utf8"));
      const matches = readLedger(ledger).filter(
        (row) =>
          row.bindingRef === expected.bindingRef &&
          row.versionRef === expected.versionRef &&
          row.consumer === expected.consumer &&
          row.env === expected.env,
      );
      const [row] = matches;
      if (
        !row ||
        matches.length !== 1 ||
        !entries.some(
          (seed) =>
            seed.bindingRef === row.bindingRef &&
            seed.workflow === row.workflow &&
            seed.job === row.job &&
            seed.env === row.env &&
            seed.consumer === row.consumer &&
            seed.issuer === row.issuer &&
            seed.purpose === row.purpose &&
            seed.resource === row.resource,
        )
      )
        throw new Error("Unknown binding");
      const { allowed, reasons, missing, reminder } = judgeIdentity(
        row,
        expected,
        Date.now(),
        operationEnd,
      );
      console.log(
        JSON.stringify({ allowed, reasons, missing, threshold: reminder?.threshold ?? null }),
      );
      if (!allowed) process.exitCode = 1;
    } catch {
      console.error("Invalid release identity request");
      process.exitCode = 1;
    }
  }
}
