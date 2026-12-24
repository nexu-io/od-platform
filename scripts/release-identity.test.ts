import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { platformLedger } from "./release-identity.ts";
import { judgeIdentity, readLedger, type Identity } from "./lib/release-identity.ts";

const now = Date.UTC(2026, 11, 12);
const hour = 3_600_000;
const iso = (hours: number) => new Date(now + hours * hour).toISOString();
const expected = {
  bindingRef: "example",
  versionRef: "issue-2",
  issuer: "issuer",
  purpose: "register",
  repo: "nexu-io/od-platform",
  workflow: "release.yml",
  job: "register",
  env: "test",
  resource: "app",
  audience: "release",
  consumer: "test-register",
  actions: ["register"],
};
const active = {
  ...expected,
  state: "active",
  owner: "primary",
  backupOwner: "backup",
  evidenceRef: "audit/1",
  issuedAt: iso(-24 * 40),
  expiresAt: iso(24 * 40),
  rotateBy: iso(24 * 7),
  lastUsedAt: null,
  checkedAt: iso(-1),
};
const check = (patch: Partial<Identity>) =>
  judgeIdentity({ ...active, ...patch }, expected, now, now + hour);

it("keeps unverified static workflow consumers separate and blocked", () => {
  const rows = readLedger(platformLedger);
  expect(rows).toHaveLength(10);
  for (const row of rows) {
    const text = readFileSync(".github/workflows/" + row.workflow, "utf8");
    expect(text).toContain("secrets." + row.bindingRef);
    expect(text).toContain("  " + row.job + ":");
    expect(check(row).allowed).toBe(false);
    expect(check(row).missing).toContain("versionRef");
  }
});

it.each([
  [720, "30d"],
  [168, "7d"],
  [48, "48h"],
  [24, "24h"],
  [0, "expired"],
] as const)("enters the %s hour threshold once per issue and consumer", (hours, threshold) => {
  const row = { ...active, rotateBy: iso(hours) };
  const first = check(row);
  expect(first.reminder?.threshold).toBe(threshold);
  expect(first.allowed).toBe(hours > 0);
  const sent = new Set([first.reminder?.key ?? ""]);
  expect(judgeIdentity(row, expected, now, now + hour, sent).reminder).toBeNull();
  expect(
    judgeIdentity({ ...row, versionRef: "issue-3" }, expected, now, now + hour, sent).reminder,
  ).not.toBeNull();
});

it("uses the earlier deadline and requires the entire operation window", () => {
  expect(check({ expiresAt: iso(1) }).reasons).toContain("coverage");
  expect(check({ rotateBy: iso(0) }).reasons).toContain("expired");
  expect(check({ rotateBy: iso(721) }).reminder).toBeNull();
  expect(check({ checkedAt: iso(-24) }).allowed).toBe(true);
  expect(check({ issuedAt: iso(-1), expiresAt: iso(2) })).toMatchObject({
    allowed: true,
    reminder: null,
  });
});

it.each([
  { owner: null },
  { backupOwner: null },
  { backupOwner: "primary" },
  { state: "revoked" },
  { checkedAt: iso(-25) },
  { checkedAt: iso(1) },
  { issuedAt: iso(1) },
  { lastUsedAt: iso(2) },
  { expiresAt: null },
  { rotateBy: null },
  { actions: null },
  { actions: ["register", "deploy"] },
  { env: "prod" },
  { audience: "other" },
  { versionRef: "issue-1" },
  { consumer: "other" },
  { repo: "fork/od-platform" },
  { evidenceRef: null },
])("fails closed on missing or mismatched metadata %j", (patch) => {
  expect(check(patch).allowed).toBe(false);
});

it("rejects duplicate records, unknown fields and malformed metadata without echoing input", () => {
  for (const entries of [
    [],
    [active, active],
    [{ ...active, value: "invalid" }],
    [{ ...active, issuedAt: "2026-02-31T00:00:00Z" }],
    [{ ...active, actions: ["*"] }],
  ]) {
    expect(() => readLedger({ ...platformLedger, entries })).toThrow(
      /^Invalid or duplicate release identity metadata$/,
    );
  }
  expect(judgeIdentity(active, expected, now, NaN).allowed).toBe(false);
});

it("judges a configured binding offline and returns only a redacted decision", () => {
  const seed = platformLedger.entries[0];
  const time = Date.now();
  const verified = {
    ...seed,
    resource: "app_" + "1".repeat(32),
    state: "active",
    owner: "primary",
    backupOwner: "backup",
    versionRef: "issue-1",
    audience: "release",
    actions: ["register"],
    checkedAt: new Date(time).toISOString(),
    issuedAt: new Date(time - hour).toISOString(),
    expiresAt: new Date(time + hour).toISOString(),
    rotateBy: new Date(time + hour).toISOString(),
    evidenceRef: "audit/test",
  };
  const run = (entry: unknown) =>
    spawnSync(process.execPath, ["scripts/release-identity.ts"], {
      input: JSON.stringify({
        ledger: { ...platformLedger, entries: [entry] },
        expected: verified,
        operationEnd: time + 60_000,
      }),
      encoding: "utf8",
    });
  const accepted = run(verified);
  expect(accepted.status).toBe(0);
  expect(JSON.parse(accepted.stdout)).toEqual({
    allowed: true,
    missing: ["lastUsedAt"],
    reasons: [],
    threshold: null,
  });
  expect(run({ ...verified, resource: "app_" + "2".repeat(32) }).status).toBe(1);
  const invalid = run({ ...verified, extra: "untrusted-input" });
  expect(invalid.status).toBe(1);
  expect(invalid.stdout + invalid.stderr).toBe("Invalid release identity request\n");
});

it("warns about known deadlines even without an issue date but denies admission", () => {
  const result = check({ issuedAt: null, rotateBy: null, expiresAt: iso(6) });
  expect(result.allowed).toBe(false);
  expect(result.reminder?.threshold).toBe("24h");
  expect(check({ state: "revoked", expiresAt: iso(6) }).reminder).toBeNull();
  expect(judgeIdentity(active, expected, now, now).allowed).toBe(false);
});

it.each([168, 720])("skips the issue-time threshold on a %s hour cycle", (hours) => {
  const row = { issuedAt: iso(0), checkedAt: iso(0), expiresAt: iso(hours), rotateBy: iso(hours) };
  expect(check(row)).toMatchObject({ allowed: true, reminder: null });
});

it("leaves resource identity for the issuer and distinguishes repository secrets", () => {
  const rows = readLedger(platformLedger);
  expect(rows.every((row) => row.resource === null)).toBe(true);
  expect(rows.find((row) => row.issuer === "Sentry")?.env).toBe("repository");
});
