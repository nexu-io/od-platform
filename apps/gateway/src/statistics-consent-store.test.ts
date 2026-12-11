import {
  ConditionalCheckFailedException,
  GetItemCommand,
  PutItemCommand,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import { randomBytes } from "node:crypto";
import { expect, it, vi, afterEach } from "vitest";
import { dynamoStatisticsConsent } from "./statistics-consent-store.ts";
import { readStatisticsConsentSettings } from "./env.ts";
import { consentLifetimeMs, choiceLifetimeMs, clockSkewMs } from "./statistics-consent-keys.ts";

afterEach(() => vi.unstubAllEnvs());

it("enforces fixed Test with separate role, Access audience and mounted config", () => {
  const roleArn = "arn:aws:iam::123456789012:role/refly-test-od-statistics-consent";
  for (const [name, value] of Object.entries({
    OD_DEPLOYMENT_ENV: "test",
    OD_STATISTICS_CONSENT_ENABLED: "1",
    OD_STATISTICS_CONSENT_ROLE_ARN: roleArn,
    OD_STATISTICS_CONSENT_CONFIG_FILE: "/fixture/config.json",
    OD_STATISTICS_CONSENT_ACCESS_ISSUER: "https://fixture.cloudflareaccess.com",
    OD_STATISTICS_CONSENT_ACCESS_AUDIENCE: "a".repeat(64),
    AWS_WEB_IDENTITY_TOKEN_FILE: "/fixture/token",
  }))
    vi.stubEnv(name, value);
  expect(readStatisticsConsentSettings()?.roleArn).toBe(roleArn);
  vi.stubEnv("OD_DESIGN_TEST_ACCESS_AUDIENCE", " " + "a".repeat(64));
  expect(() => readStatisticsConsentSettings()).toThrow("Invalid Test statistics consent settings");
  vi.stubEnv("OD_DESIGN_TEST_ACCESS_AUDIENCE", "");
  vi.stubEnv("AWS_ROLE_ARN", " " + roleArn);
  expect(() => readStatisticsConsentSettings()).toThrow("Invalid Test statistics consent settings");
  vi.stubEnv("AWS_ROLE_ARN", "");
  vi.stubEnv("AWS_WEB_IDENTITY_TOKEN_FILE", " ");
  expect(() => readStatisticsConsentSettings()).toThrow("Invalid Test statistics consent settings");
  vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
  expect(readStatisticsConsentSettings()).toBeUndefined();
});

it("uses strong reads, an exact conditional update and a TTL tombstone", async () => {
  const table = "fixture";
  const subject = "fixture";
  const signal = new AbortController().signal;
  const revision = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + consentLifetimeMs;
  const deleteAfter = Math.ceil((expiresAt + choiceLifetimeMs + 2 * clockSkewMs) / 1000);
  const value = { revision, granted: true, expiresAt, deleteAfter };
  const item = {
    subject: { S: subject },
    revision: { S: revision },
    granted: { BOOL: true },
    expiresAt: { N: String(expiresAt) },
    deleteAfter: { N: String(deleteAfter) },
  };
  const send = vi
    .fn<
      (
        command: GetItemCommand | PutItemCommand,
        options: { abortSignal: AbortSignal },
      ) => Promise<unknown>
    >()
    .mockResolvedValueOnce({ Item: item })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(
      new ConditionalCheckFailedException({ message: "conditional", $metadata: {} }),
    )
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ Item: { ...item, deleteAfter: { N: "0" } } });
  const store = dynamoStatisticsConsent({ send } as unknown as DynamoDBClient, table);
  expect(await store.read(subject, signal)).toEqual(value);
  expect(send.mock.calls[0]?.[0].input).toEqual({
    TableName: table,
    ConsistentRead: true,
    Key: { subject: item.subject },
  });
  expect(await store.compareAndSet(subject, undefined, value, signal)).toBe(true);
  expect(send.mock.calls[1]?.[0].input).toMatchObject({
    Item: item,
    ConditionExpression: "attribute_not_exists(#subject)",
  });
  expect(await store.compareAndSet(subject, revision, value, signal)).toBe(true);
  expect(send.mock.calls[2]?.[0].input).toMatchObject({
    Item: item,
    ConditionExpression: "#revision = :expected",
    ExpressionAttributeValues: { ":expected": { S: revision } },
  });
  expect(await store.compareAndSet(subject, revision, value, signal)).toBe(false);
  await expect(store.read(subject, signal)).rejects.toThrow("offline");
  await expect(store.read(subject, signal)).rejects.toThrow("Invalid statistics consent record");
  for (const [, options] of send.mock.calls) expect(options.abortSignal).toBe(signal);
});
