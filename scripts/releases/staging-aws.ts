import { execFileSync } from "node:child_process";
import { STAGING_ACCOUNT, STAGING_REGION } from "../../registry/staging-release.ts";

export function assertStagingRole(roleArn: string) {
  const identity = JSON.parse(
    execFileSync(
      "aws",
      [
        "sts",
        "get-caller-identity",
        "--region",
        STAGING_REGION,
        "--output",
        "json",
        "--no-cli-pager",
      ],
      { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] },
    ),
  ) as { Arn?: string; Account?: string };
  const role = roleArn.split("/")[1];
  if (
    identity.Account !== STAGING_ACCOUNT ||
    typeof identity.Arn !== "string" ||
    !identity.Arn.startsWith(`arn:aws:sts::${STAGING_ACCOUNT}:assumed-role/${role}/`)
  )
    throw new Error("Staging operation requires the dedicated publisher role");
}
