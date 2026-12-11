import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";

import type { readFeatureSettings } from "./env.ts";
import type { TestFeatureInputs } from "./feature-decision.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
import { motionSessionIdentity } from "./motion-session.ts";
import type { GatewayRegistry } from "./registry.ts";

type Settings = NonNullable<ReturnType<typeof readFeatureSettings>>;

function clientFor({ region, roleArn, webIdentityTokenFile }: Settings) {
  const requestHandler = {
    connectionTimeout: 500,
    requestTimeout: 1_000,
    throwOnRequestTimeout: true,
  };
  return new DynamoDBClient({
    region,
    maxAttempts: 1,
    requestHandler,
    credentials: fromTokenFile({
      roleArn,
      webIdentityTokenFile,
      clientConfig: { region, maxAttempts: 1, requestHandler },
    }),
  });
}

export function featureSnapshotReader(
  settings: Settings,
  client = clientFor(settings),
): TestFeatureInputs["read"] {
  return async () => {
    const { Item } = await client.send(
      new GetItemCommand({
        TableName: settings.table,
        Key: { pk: { S: "test#workbench#current" }, sk: { S: "snapshot" } },
        ConsistentRead: true,
      }),
      { abortSignal: AbortSignal.timeout(1_500) },
    );
    if (!Item) return;
    const generation = Number(Item.generation?.N);
    const digest = Item.digest?.S;
    const bytes = Item.bytes?.S;
    if (
      Item.pk?.S !== "test#workbench#current" ||
      Item.sk?.S !== "snapshot" ||
      Item.plane?.S !== "workbench" ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      typeof digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      typeof bytes !== "string"
    )
      throw new Error("Invalid registered feature snapshot");
    return { bytes, registration: { plane: "workbench", digest, generation } };
  };
}

export function motionFeatureIdentity(
  registry: GatewayRegistry,
  send = fetchWithHost,
): TestFeatureInputs["identity"] {
  const resolve = motionSessionIdentity(registry, send);
  return async (request) => {
    const identity = await resolve(request);
    return identity?.kind === "account" ? { accountId: identity.id, organizations: [] } : undefined;
  };
}
