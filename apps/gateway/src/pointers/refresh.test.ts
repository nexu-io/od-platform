import { GetItemCommand, type DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPointerSettings } from "../env.ts";
import { dynamoCurrentReader } from "./dynamo.ts";
import { initialPointer, selectedRelease, type CurrentPointer } from "./model.ts";
import { refreshingPointer } from "./refresh.ts";

const key = { environment: "test", app: "motion" };
const { audit: _, ...initial } = initialPointer(key);
const stable = "a".repeat(64);
const candidate = "b".repeat(64);
const valid: CurrentPointer = {
  ...initial,
  generation: 1,
  stable,
  candidate,
  weight: 100,
  rolloutId: "rollout",
  hostFingerprint: ["c".repeat(64)],
  approval: "test-approval",
};

function item(pointer: CurrentPointer) {
  return {
    Item: {
      payload: { S: JSON.stringify(pointer) },
      generation: { N: String(pointer.generation) },
    },
  };
}

describe("compact DynamoDB pointer reader", () => {
  it("reads only the strongly consistent current item, with empty state as generation zero", async () => {
    const send = vi
      .fn<(command: GetItemCommand) => Promise<unknown>>()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(item(valid));
    const reader = dynamoCurrentReader({ send } as unknown as DynamoDBClient, "test-table", key);
    expect(await reader()).toEqual(initial);
    expect(await reader()).toEqual(valid);
    expect(send).toHaveBeenCalledTimes(2);
    for (const [command] of send.mock.calls) {
      expect(command).toBeInstanceOf(GetItemCommand);
      expect(command.input).toEqual({
        TableName: "test-table",
        Key: { pk: { S: "test#motion" }, sk: { S: "current" } },
        ConsistentRead: true,
      });
    }
  });

  it.each([
    { ...valid, environment: "prod" },
    { ...valid, app: "game" },
    { ...valid, generation: -1 },
    { ...valid, generation: 0 },
    { ...valid, approval: null },
    { ...valid, hostFingerprint: [] },
    { ...valid, audit: [] },
    { ...valid, weight: 101 },
  ])("rejects invalid current records", async (pointer) => {
    const send = vi
      .fn<(command: GetItemCommand) => Promise<unknown>>()
      .mockResolvedValue(item(pointer));
    const read = dynamoCurrentReader({ send } as unknown as DynamoDBClient, "test-table", key);
    await expect(read()).rejects.toThrow(
      /Invalid DynamoDB current pointer|Invalid release pointer state|DynamoDB pointer requires approval/,
    );
  });
});

it("coalesces refreshes, retains a validated stable graph on read failure, and honors kill", async () => {
  let now = 0;
  const read = vi
    .fn<() => Promise<CurrentPointer>>()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce(valid)
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ ...valid, generation: 2, kill: true })
    .mockResolvedValueOnce(valid);
  const choose = vi.fn<(pointer: CurrentPointer) => Promise<string>>(async (pointer) =>
    selectedRelease(pointer),
  );
  const refresh = refreshingPointer(read, choose, () => now);
  expect(await refresh()).toEqual({ mismatch: true, unavailable: true });
  now = 2_000;
  expect(await Promise.all([refresh(), refresh(), refresh()])).toEqual([stable, stable, stable]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(await refresh()).toBe(stable);
  now = 4_000;
  expect(await refresh()).toBe(stable);
  now = 6_000;
  expect(await refresh()).toBe("b4");
  now = 8_000;
  expect(await refresh()).toBe("b4");
  expect(choose).toHaveBeenCalledTimes(2);
});

it("does not retain an old selection after a confirmed unsafe graph", async () => {
  let now = 0;
  const read = vi
    .fn<() => Promise<CurrentPointer>>()
    .mockResolvedValueOnce(valid)
    .mockResolvedValueOnce({
      ...valid,
      generation: 2,
      kill: true,
      emergencyFallback: "d".repeat(64),
    })
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce(valid)
    .mockResolvedValueOnce({ ...initial, generation: 3 });
  const refresh = refreshingPointer(
    read,
    async (pointer) => {
      const target = selectedRelease(pointer);
      if (target !== stable && target !== "b4") throw new Error("unknown graph");
      return target;
    },
    () => now,
  );
  expect(await refresh()).toBe(stable);
  for (now of [2_000, 4_000, 6_000]) {
    expect(await refresh()).toEqual({ mismatch: true, unavailable: true });
  }
  now = 8_000;
  expect(await refresh()).toBe("b4");
});

describe("gateway pointer settings", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("defaults off even when a table is configured", () => {
    vi.stubEnv("OD_POINTER_DDB_ENABLED", undefined);
    vi.stubEnv("OD_POINTER_DDB_TABLE", "test-table");
    expect(readPointerSettings()).toBeUndefined();
  });

  it("requires Test and a separate reader role with the projected identity token", () => {
    vi.stubEnv("AWS_ROLE_ARN", "arn:aws:iam::123456789012:role/archive-reader");
    vi.stubEnv("OD_POINTER_DDB_ENABLED", "1");
    vi.stubEnv("OD_POINTER_DDB_TABLE", "test-table");
    vi.stubEnv("OD_POINTER_DDB_REGION", "us-east-1");
    vi.stubEnv("OD_POINTER_DDB_READ_ROLE_ARN", "arn:aws:iam::123456789012:role/test-reader");
    vi.stubEnv("AWS_WEB_IDENTITY_TOKEN_FILE", "/var/run/token");
    vi.stubEnv("OD_DEPLOYMENT_ENV", "prod");
    expect(() => readPointerSettings()).toThrow("test deployment");
    vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
    expect(readPointerSettings()).toMatchObject({ table: "test-table", region: "us-east-1" });
    vi.stubEnv("OD_POINTER_DDB_READ_ROLE_ARN", "arn:aws:iam::123456789012:role/archive-reader");
    expect(() => readPointerSettings()).toThrow("must differ from AWS_ROLE_ARN");
    vi.stubEnv("OD_POINTER_DDB_READ_ROLE_ARN", undefined);
    expect(() => readPointerSettings()).toThrow("dedicated IRSA");
  });

  it("requires a nonblank explicit local profile and does not use an ambient archive role", () => {
    vi.stubEnv("OD_POINTER_DDB_ENABLED", "1");
    vi.stubEnv("OD_POINTER_DDB_TABLE", "test-table");
    vi.stubEnv("OD_POINTER_DDB_REGION", "us-east-1");
    vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
    vi.stubEnv("AWS_ROLE_ARN", undefined);
    vi.stubEnv("AWS_WEB_IDENTITY_TOKEN_FILE", undefined);
    vi.stubEnv("OD_POINTER_DDB_READ_ROLE_ARN", undefined);
    vi.stubEnv("AWS_PROFILE", "  ");
    expect(() => readPointerSettings()).toThrow("dedicated IRSA");
    vi.stubEnv("AWS_PROFILE", "local-test");
    expect(readPointerSettings()).toEqual({
      table: "test-table",
      region: "us-east-1",
      profile: "local-test",
    });
  });
});

it("retains B4 as a known undefined value and rejects same-generation mutation", async () => {
  let now = 0;
  const read = vi
    .fn<() => Promise<CurrentPointer>>()
    .mockResolvedValueOnce(initial)
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ ...initial, kill: true });
  const validate = vi
    .fn<(pointer: CurrentPointer) => Promise<undefined>>()
    .mockResolvedValue(undefined);
  const refresh = refreshingPointer(read, validate, () => now);
  expect(await refresh()).toBeUndefined();
  now = 2_000;
  expect(await refresh()).toBeUndefined();
  now = 4_000;
  expect(await refresh()).toBeUndefined();
  expect(validate).toHaveBeenCalledTimes(1);
});

it("rejects generation mismatch, illegal JSON and missing payload, and accepts an initial guard kill", async () => {
  const current = { ...initial, generation: 1, kill: true };
  const send = vi
    .fn<(command: GetItemCommand, options?: unknown) => Promise<unknown>>()
    .mockResolvedValueOnce({ Item: { ...item(current).Item, generation: { N: "2" } } })
    .mockResolvedValueOnce({ Item: { generation: { N: "1" }, payload: { S: "invalid" } } })
    .mockResolvedValueOnce({ Item: { generation: { N: "1" } } })
    .mockResolvedValueOnce(item(current));
  const read = dynamoCurrentReader({ send } as unknown as DynamoDBClient, "test-table", key);
  await expect(read()).rejects.toThrow("Invalid DynamoDB current pointer");
  await expect(read()).rejects.toThrow(SyntaxError);
  await expect(read()).rejects.toThrow("Missing release pointer payload");
  expect(await read()).toEqual(current);
  expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ abortSignal: expect.any(AbortSignal) });
});

it("expires the selected graph lease rather than serving it indefinitely on read failures", async () => {
  let now = 0;
  const read = vi
    .fn<() => Promise<CurrentPointer>>()
    .mockResolvedValueOnce(valid)
    .mockRejectedValue(new Error("unreachable"));
  const refresh = refreshingPointer(
    read,
    async (pointer) => selectedRelease(pointer),
    () => now,
    5_000,
  );
  expect(await refresh()).toBe(stable);
  now = 4_000;
  expect(await refresh()).toBe(stable);
  now = 5_000;
  expect(await refresh()).toEqual({ mismatch: true, unavailable: true });
});

it("rejects a pointer table shared with feature decisions", () => {
  vi.stubEnv("OD_POINTER_DDB_ENABLED", "1");
  vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
  vi.stubEnv("OD_POINTER_DDB_TABLE", "test-pointer");
  vi.stubEnv("OD_POINTER_DDB_REGION", "us-east-1");
  vi.stubEnv("OD_FEATURE_DDB_TABLE", "test-pointer");
  try {
    expect(() => readPointerSettings()).toThrow("separate table and reader");
  } finally {
    vi.unstubAllEnvs();
  }
});
