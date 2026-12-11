import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STAGING_ACCOUNT, STAGING_POINTER_PUBLISHER } from "../../registry/staging-release.ts";
import { assertStagingRole } from "./staging-aws.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn<typeof execFileSync>() }));
const exec = vi.mocked(execFileSync);
const role = STAGING_POINTER_PUBLISHER.split("/").at(-1);
const arn = `arn:aws:sts::${STAGING_ACCOUNT}:assumed-role/${role}/fixture`;

beforeEach(() => {
  vi.stubEnv("AWS_ACCESS_KEY_ID", "fixture");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "fixture");
  vi.stubEnv("AWS_SESSION_TOKEN", "fixture");
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_DEFAULT_PROFILE", undefined);
  exec.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

it("admits only the dedicated temporary publisher role", () => {
  exec.mockReturnValue(JSON.stringify({ Account: STAGING_ACCOUNT, Arn: arn }));
  expect(() => assertStagingRole(STAGING_POINTER_PUBLISHER)).not.toThrow();
});

it.each(["AWS_SESSION_TOKEN", "AWS_PROFILE", "AWS_DEFAULT_PROFILE"])(
  "rejects invalid or ambiguous credential mode %s",
  (variable) => {
    vi.stubEnv(variable, variable === "AWS_SESSION_TOKEN" ? undefined : "alternate");
    expect(() => assertStagingRole(STAGING_POINTER_PUBLISHER)).toThrow(
      "unambiguous temporary role session",
    );
    expect(exec).not.toHaveBeenCalled();
  },
);

it.each([
  arn.replace("staging", "test"),
  arn.replace(STAGING_ACCOUNT, "123456789012"),
  STAGING_POINTER_PUBLISHER,
])("rejects an inexact caller identity %s", (caller) => {
  exec.mockReturnValue(JSON.stringify({ Account: STAGING_ACCOUNT, Arn: caller }));
  expect(() => assertStagingRole(STAGING_POINTER_PUBLISHER)).toThrow("dedicated publisher role");
});
