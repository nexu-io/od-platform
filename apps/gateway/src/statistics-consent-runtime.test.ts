import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDirectory } from "../../../scripts/lib/temp-directory.ts";
import { loadStatisticsConsent } from "./statistics-consent-runtime.ts";

it("rejects expired or oversized synthetic windows and unapproved internal account lists", async () => {
  using temp = tempDirectory("od-consent-config-");
  const configFile = join(temp.path, "config.json");
  const settings = {
    configFile,
    roleArn: "arn:aws:iam::123456789012:role/refly-test-od-statistics-consent",
    webIdentityTokenFile: "/fixture-token",
    issuer: "https://fixture.cloudflareaccess.com",
    audience: "a".repeat(64),
  };
  const config = {
    enabledUntil: Date.now() + 60_000,
    keys: {
      active: "1",
      lookup: randomBytes(32).toString("base64url"),
      signing: { "1": randomBytes(32).toString("base64url") },
    },
    approvedAccounts: ["fixture"],
    internalAccounts: ["fixture"],
  };
  const load = async (patch: Partial<typeof config>) => {
    await writeFile(configFile, JSON.stringify({ ...config, ...patch }), { mode: 0o600 });
    return loadStatisticsConsent({ products: [] }, settings);
  };
  await expect(load({ enabledUntil: Date.now() - 1 })).rejects.toThrow(
    "Invalid synthetic consent approval expiry",
  );
  await expect(load({ enabledUntil: Date.now() + 8 * 86_400_000 })).rejects.toThrow(
    "Invalid synthetic consent approval expiry",
  );
  await expect(load({ internalAccounts: ["other"] })).rejects.toThrow(
    "Internal accounts must be approved synthetic accounts",
  );
  const authority = await load({});
  expect(
    await authority.audience(new Request("https://apps-test.powerformer.net/")),
  ).toBeUndefined();
});
