import { GetItemCommand, type DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { afterEach, expect, it, vi } from "vitest";
import { MOTION_PRODUCT } from "../../../registry/motion-delivery.ts";
import { readFeatureSettings } from "./env.ts";
import { featureSnapshotReader, motionFeatureIdentity } from "./feature-runtime.ts";

const settings = {
  table: "refly-test-od-feature-flags",
  region: "us-east-1",
  roleArn: "arn:aws:iam::123456789012:role/refly-test-od-feature-flags-reader",
  webIdentityTokenFile: "/fixture-token",
};
const item = {
  pk: { S: "test#workbench#current" },
  sk: { S: "snapshot" },
  plane: { S: "workbench" },
  generation: { N: "1" },
  digest: { S: "a".repeat(64) },
  bytes: { S: "{}" },
};
const registry = {
  products: [{ name: MOTION_PRODUCT, serviceUrl: "http://fixture.invalid/base" }],
  sharedSessionCookies: { [MOTION_PRODUCT]: "om_session" },
};
const request = () =>
  new Request("https://apps-test.powerformer.net/__od/features/v1/test?accountId=forged", {
    headers: {
      cookie: "other=ignored; om_session=fixture",
      "x-account-id": "forged",
      authorization: "Bearer ignored",
    },
  });
const identity = {
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { id: "qa", email: "fixture.invalid" },
};

afterEach(() => vi.unstubAllEnvs());
it("requires the exact Test reader configuration, never an ambient role", () => {
  for (const [key, value] of Object.entries({
    OD_DEPLOYMENT_ENV: "test",
    OD_FEATURE_DDB_ENABLED: "1",
    OD_FEATURE_DDB_TABLE: settings.table,
    OD_FEATURE_DDB_REGION: settings.region,
    OD_FEATURE_DDB_READ_ROLE_ARN: settings.roleArn,
    AWS_WEB_IDENTITY_TOKEN_FILE: settings.webIdentityTokenFile,
  }))
    vi.stubEnv(key, value);
  expect(readFeatureSettings()).toEqual(settings);
  vi.stubEnv("AWS_ROLE_ARN", settings.roleArn);
  expect(() => readFeatureSettings()).toThrow("Invalid Test feature reader settings");
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(readFeatureSettings()).toBeUndefined();
});

it("strongly reads only the current registered snapshot and never falls back after failure", async () => {
  const send = vi
    .fn<(command: GetItemCommand) => Promise<unknown>>()
    .mockResolvedValueOnce({ Item: item })
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error("offline"));
  const read = featureSnapshotReader(settings, { send } as unknown as DynamoDBClient);
  expect(await read()).toEqual({
    bytes: "{}",
    registration: { plane: "workbench", generation: 1, digest: item.digest.S },
  });
  expect(send.mock.calls[0]?.[0]).toBeInstanceOf(GetItemCommand);
  expect(send.mock.calls[0]?.[0].input).toEqual({
    TableName: settings.table,
    Key: { pk: item.pk, sk: item.sk },
    ConsistentRead: true,
  });
  expect(await read()).toBeUndefined();
  await expect(read()).rejects.toThrow("offline");
});

it.each([
  { plane: { S: "runtime" } },
  { generation: { N: "0" } },
  { digest: { S: "invalid" } },
  { pk: { S: "other" } },
])("rejects an invalid current item %j", async (patch) => {
  const send = vi
    .fn<(command: GetItemCommand) => Promise<unknown>>()
    .mockResolvedValue({ Item: { ...item, ...patch } });
  await expect(
    featureSnapshotReader(settings, { send } as unknown as DynamoDBClient)(),
  ).rejects.toThrow("Invalid registered feature snapshot");
});

it("forwards only the real session cookie to the configured Motion service and fixed Test host", async () => {
  const send = vi.fn<(request: Request) => Promise<Response>>(async () => Response.json(identity));
  expect(await motionFeatureIdentity(registry, send)(request())).toEqual({
    accountId: "qa",
    organizations: [],
  });
  const forwarded = send.mock.calls[0]![0];
  expect(forwarded.url).toBe("http://fixture.invalid/base/auth/me");
  expect(Object.fromEntries(forwarded.headers)).toEqual({
    accept: "application/json",
    cookie: "om_session=fixture",
    host: "apps-test.powerformer.net",
  });
  expect(forwarded.redirect).toBe("manual");
});

it.each([
  {},
  { authMode: "dev" },
  { authMethod: "pat" },
  { authenticated: false },
  { user: { id: "" } },
])("rejects an unverified Motion response %j", async (patch) => {
  const send = vi.fn<(request: Request) => Promise<Response>>(async () =>
    Response.json(Object.keys(patch).length ? { ...identity, ...patch } : patch),
  );
  expect(await motionFeatureIdentity(registry, send)(request())).toBeUndefined();
});

it("does not forward absent or duplicate session cookies, or follow redirects", async () => {
  const send = vi.fn<(request: Request) => Promise<Response>>(
    async () =>
      new Response(null, { status: 302, headers: { Location: "https://fixture.invalid" } }),
  );
  const verify = motionFeatureIdentity(registry, send);
  expect(await verify(new Request(request().url))).toBeUndefined();
  expect(
    await verify(new Request(request().url, { headers: { cookie: "om_session=a; om_session=b" } })),
  ).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
  expect(await verify(request())).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
});
