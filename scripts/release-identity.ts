import { readFileSync } from "node:fs";
import { judgeIdentity, readLedger, type Identity } from "./lib/release-identity.ts";

function binding(
  bindingRef: string,
  issuer: string,
  workflow: string,
  job: string,
  env: string,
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
    resource: null,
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
const host = "register-production-host.yml";
const entries = [
  binding(fixed, "Orbit", host, "register", "orbit-test", "register"),
  binding("ORBIT_OD_COVER_BUILD_TOKEN", "Orbit", host, "register", "orbit-test", "register"),
  binding("ORBIT_HOST_READER", "Orbit", host, "register", "orbit-test", "read-apps-and-releases"),
  binding(
    fixed,
    "Orbit",
    gateway,
    "register-fixed-test",
    "orbit-test",
    "register-and-publish-test",
  ),
  binding(
    fixed,
    "Orbit",
    "publish-gateway-image.yml",
    "register-bootstrap",
    "orbit-test",
    "register-bootstrap",
  ),
  binding("ORBIT_OD_GRA_BUILD_TOKEN", "Orbit", gateway, "register", "orbit-test", "register"),
  binding(
    "ORBIT_OD_STAGING_GATEWAY_BUILD_TOKEN",
    "Orbit",
    "publish-staging-release.yml",
    "publish",
    "od-staging-publish",
    "register",
  ),
  binding(
    "OD_DESIGN_TEST_ORBIT_BUILD_TOKEN",
    "Orbit",
    "publish-design-test-artifacts.yml",
    "publish",
    "orbit-test-design",
    "register",
  ),
  binding(
    "ORBIT_SITE_MERGE_BUILD_TOKEN",
    "Orbit",
    "site-merge-gateway.yml",
    "register",
    "orbit-test",
    "register",
  ),
  binding("SENTRY_AUTH_TOKEN", "Sentry", gateway, "publish", "repository", "upload-symbols"),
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
            seed.purpose === row.purpose,
        )
      )
        throw new Error("Unknown binding");
      if (
        row.issuer === "Orbit" &&
        row.resource !== null &&
        !/^app_[a-f0-9]{32}$/.test(row.resource)
      )
        throw new Error("Invalid Orbit application");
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
