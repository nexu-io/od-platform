import { readFile } from "node:fs/promises";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";
import { isRecord } from "../../../registry/motion-delivery.ts";
import type { readStatisticsConsentSettings } from "./env.ts";
import { motionSessionIdentity } from "./motion-session.ts";
import { accessVerifier } from "./preview/access.ts";
import type { GatewayRegistry } from "./registry.ts";
import { createStatisticsConsent } from "./statistics-consent.ts";
import { consentKeys } from "./statistics-consent-keys.ts";
import { dynamoStatisticsConsent } from "./statistics-consent-store.ts";

function accountSet(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    !value.every(
      (id): id is string =>
        typeof id === "string" && id.length > 0 && id.length <= 256 && id.trim() === id,
    )
  )
    throw new Error("Invalid authorized synthetic account list");
  return new Set(value);
}

export async function loadStatisticsConsent(
  registry: GatewayRegistry,
  settings: NonNullable<ReturnType<typeof readStatisticsConsentSettings>>,
) {
  const config: unknown = JSON.parse(await readFile(settings.configFile, "utf8"));
  if (!isRecord(config)) throw new Error("Invalid statistics consent configuration");
  const enabledUntil = config.enabledUntil;
  if (
    typeof enabledUntil !== "number" ||
    !Number.isSafeInteger(enabledUntil) ||
    enabledUntil <= Date.now() ||
    enabledUntil > Date.now() + 7 * 86_400_000
  )
    throw new Error("Invalid synthetic consent approval expiry");
  const keys = consentKeys(config.keys);
  const approvedAccounts = accountSet(config.approvedAccounts);
  const internalAccounts = accountSet(config.internalAccounts);
  if ([...internalAccounts].some((id) => !approvedAccounts.has(id)))
    throw new Error("Internal accounts must be approved synthetic accounts");
  const requestHandler = {
    connectionTimeout: 400,
    requestTimeout: 1_000,
    throwOnRequestTimeout: true,
  };
  const region = "us-east-1";
  const client = new DynamoDBClient({
    region,
    maxAttempts: 1,
    requestHandler,
    credentials: fromTokenFile({
      roleArn: settings.roleArn,
      webIdentityTokenFile: settings.webIdentityTokenFile,
      clientConfig: { region, maxAttempts: 1, requestHandler },
    }),
  });
  const verify = accessVerifier(settings.issuer, fetch, Date.now);
  const session = motionSessionIdentity(registry);
  return createStatisticsConsent({
    keys,
    store: dynamoStatisticsConsent(client, "refly-test-od-statistics-consent"),
    admit: async (request) =>
      Date.now() < enabledUntil &&
      (await verify(request, settings.audience)) &&
      Date.now() < enabledUntil,
    session: (request) => session(request, true),
    approvedAccounts,
    internalAccounts,
  });
}
