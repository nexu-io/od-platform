import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";
import { fromTokenFile } from "@aws-sdk/credential-provider-web-identity";
import { isRecord, MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import type { readFeatureSettings } from "./env.ts";
import type { TestFeatureInputs } from "./feature-decision.ts";
import { fetchWithHost } from "./fetch-with-host.ts";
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
  const product = registry.products.find(({ name }) => name === MOTION_PRODUCT);
  const cookieName = registry.sharedSessionCookies?.[MOTION_PRODUCT];
  return async (request) => {
    if (!product?.serviceUrl || !cookieName) return;
    const cookies = (request.headers.get("cookie") ?? "")
      .split(";")
      .map((pair) => pair.trim())
      .filter((pair) => pair.startsWith(`${cookieName}=`));
    const cookie = cookies[0];
    if (cookies.length !== 1 || !cookie || cookie.length <= cookieName.length + 1) return;
    const url = new URL(product.serviceUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/auth/me`;
    url.search = "";
    url.hash = "";
    const response = await send(
      new Request(url, {
        headers: { host: "apps-test.powerformer.net", cookie, accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(1_500)]),
      }),
    );
    if (
      response.status !== 200 ||
      !response.headers.get("content-type")?.startsWith("application/json")
    ) {
      await response.body?.cancel();
      return;
    }
    const body: unknown = await response.json();
    if (
      !isRecord(body) ||
      body.authenticated !== true ||
      body.authMode !== "oidc" ||
      body.authMethod !== "session_cookie" ||
      !isRecord(body.user) ||
      typeof body.user.id !== "string" ||
      !body.user.id ||
      body.user.id.trim() !== body.user.id
    )
      return;
    return { accountId: body.user.id, organizations: [] };
  };
}
