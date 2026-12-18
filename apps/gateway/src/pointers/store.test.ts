import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  GetItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  type AttributeValue,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";

import { tempDirectory } from "../../../../scripts/lib/temp-directory.ts";
import { imageRollout } from "../../../../registry/production-release.ts";
import { MOTION_PRODUCT } from "../../../../registry/motion-delivery.ts";
import { dynamoPointerStore } from "./dynamo.ts";
import { FilePointerStore } from "./file.ts";
import {
  initialPointer,
  PointerConflict,
  readPointer,
  readState,
  selectedRelease,
  type AuditChange,
} from "./model.ts";

const key = { environment: "local", app: MOTION_PRODUCT };
const a = "a".repeat(64);
const b = "b".repeat(64);
const change = {
  actor: "operator",
  at: "2026-12-08T00:00:00.000Z",
  reason: "release",
  source: "release",
} satisfies AuditChange;
const guard = {
  ...change,
  actor: "guard",
  reason: "reduce",
  source: "guard",
} satisfies AuditChange;
const rollout = {
  ...readState(initialPointer(key)),
  stable: a,
  candidate: b,
  rolloutId: "r1",
  weight: 100,
  rules: [{ kind: "internal" as const }],
  hostFingerprint: [a],
  approval: "approval-1",
};

describe.each(["file", "dynamo"] as const)("%s pointer store", (backend) => {
  it("serializes CAS, prevents ABA, and appends immutable history", async () => {
    using temp = tempDirectory("od-pointer-");
    const db = mockDynamo();
    const store = () =>
      backend === "file"
        ? new FilePointerStore(temp.path, key)
        : dynamoPointerStore("local", "local-table", key, db.client);
    const left = store();
    const right = store();
    expect(await left.read()).toEqual(initialPointer(key));
    const results = await Promise.allSettled([
      left.compareAndSwap(0, rollout, change),
      right.compareAndSwap(0, rollout, change),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toEqual([
      { status: "rejected", reason: expect.any(PointerConflict) },
    ]);
    const first = await right.read();
    expect(first.generation).toBe(1);
    const second = await left.compareAndSwap(1, { ...rollout, weight: 5 }, guard);
    const third = await right.compareAndSwap(2, { ...rollout, weight: 5, kill: true }, guard);
    expect(third.generation).toBe(3);
    expect(third.audit.slice(0, 1)).toEqual(first.audit);
    expect(third.audit.slice(0, 2)).toEqual(second.audit);
    expect(selectedRelease(third)).toBe("b4");
    await expect(
      left.compareAndSwap(3, { ...rollout, weight: 0, kill: false }, guard),
    ).rejects.toThrow("only reduce");
    await expect(
      left.compareAndSwap(3, { ...rollout, weight: 100, kill: true }, guard),
    ).rejects.toThrow("only reduce");
    await expect(
      left.compareAndSwap(3, { ...readState(third), stable: b, candidate: a }, guard),
    ).rejects.toThrow("only reduce");
    await expect(left.compareAndSwap(3, readState(third), guard)).rejects.toThrow("only reduce");
    const restored = await left.compareAndSwap(3, rollout, change);
    expect(restored.generation).toBe(4);
    expect(selectedRelease(restored)).toBe(a);
    await expect(right.compareAndSwap(1, rollout, change)).rejects.toBeInstanceOf(PointerConflict);
    restored.audit[0]!.state.stable = b;
    expect((await right.read()).audit[0]!.state.stable).toBe(a);
    expect((await right.read()).generation).toBe(4);
  });

  it("allows the guard to kill generation zero without inventing approval", async () => {
    using temp = tempDirectory("od-pointer-zero-");
    const store =
      backend === "file"
        ? new FilePointerStore(temp.path, key)
        : dynamoPointerStore("local", "local-table", key, mockDynamo().client);
    const zero = initialPointer(key);
    const killed = await store.compareAndSwap(0, { ...readState(zero), kill: true }, guard);
    expect(killed).toMatchObject({ generation: 1, kill: true, approval: null });
    expect(await store.read()).toEqual(killed);
  });

  it("rejects malformed state and leaves the pointer unchanged", async () => {
    using temp = tempDirectory("od-pointer-invalid-");
    const store =
      backend === "file"
        ? new FilePointerStore(temp.path, key)
        : dynamoPointerStore("local", "local-table", key, mockDynamo().client);
    for (const state of [
      { ...rollout, stable: "https://untrusted.example" },
      { ...rollout, weight: 101 },
      { ...rollout, candidate: null },
      { ...rollout, approval: null },
      { ...rollout, rules: [{ kind: "internal" as const, expression: "eval" }] },
    ])
      await expect(store.compareAndSwap(0, state, change)).rejects.toThrow(
        /Invalid release pointer state|approval reference/,
      );
    expect(await store.read()).toEqual(initialPointer(key));
  });
});

it("migrates legacy history in place and only reverses a format-only migration", async () => {
  using temp = tempDirectory("od-pointer-legacy-");
  const file = join(temp.path, "pointer.json");
  const legacy = {
    schema: 1,
    active: a,
    audit: [
      { from: null, to: a, actor: change.actor, at: change.at, reason: change.reason, hosts: [b] },
    ],
  };
  await writeFile(file, JSON.stringify(legacy));
  const store = new FilePointerStore(temp.path, key);
  const projected = await store.read();
  expect(projected.generation).toBe(1);
  expect(projected.stable).toBe(a);
  expect(projected.hostFingerprint).toEqual([b]);
  await expect(store.migrate(0)).rejects.toBeInstanceOf(PointerConflict);
  await store.migrate(1);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(projected);
  await store.migrate(1, true);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(legacy);
  await store.compareAndSwap(1, rollout, change);
  await expect(store.migrate(2, true)).rejects.toThrow("after a v2 write");
  expect((await store.read()).generation).toBe(2);
});

it.each([undefined, [b]])(
  "allows the guard to kill a migrated release with legacy hosts %j",
  async (hosts) => {
    using temp = tempDirectory("od-pointer-legacy-kill-");
    await writeFile(
      join(temp.path, "pointer.json"),
      JSON.stringify({
        schema: 1,
        active: a,
        audit: [
          { from: null, to: a, at: change.at, actor: change.actor, reason: change.reason, hosts },
        ],
      }),
    );
    const store = new FilePointerStore(temp.path, key);
    await store.migrate(1);
    const before = await store.read();
    const killed = await store.compareAndSwap(1, { ...readState(before), kill: true }, guard);
    expect(killed).toMatchObject({
      generation: 2,
      kill: true,
      approval: null,
      hostFingerprint: hosts ?? [],
    });
    expect(selectedRelease(killed)).toBe("b4");
    expect((await store.read()).audit.slice(0, 1)).toEqual(before.audit);
    await expect(store.migrate(2, true)).rejects.toThrow("after a v2 write");
  },
);

it("commits only one concurrent production step and journals a direct rollback", async () => {
  const db = mockDynamo();
  const store = dynamoPointerStore(
    "local",
    "local-table",
    { ...key, environment: "prod" },
    db.client,
  );
  const state = {
    ...rollout,
    emergencyFallback: a,
    rules: [],
    rolloutId: imageRollout("sha256:" + a),
    weight: 0,
  };
  await store.compareAndSwap(0, state, change);
  const step = (expected: number, weight: number) =>
    store.compareAndSwap(expected, { ...state, weight }, change);
  const results = await Promise.allSettled([step(1, 1), step(1, 1)]);
  expect(results.filter((result) => result.status === "rejected")).toEqual([
    { status: "rejected", reason: expect.any(PointerConflict) },
  ]);
  await expect(step(2, 25)).rejects.toThrow("one production weight step");
  await step(2, 5);
  await step(3, 0);
  await expect(step(3, 25)).rejects.toThrow(PointerConflict);
  const current = await store.read();
  expect(current).toMatchObject({ generation: 4, weight: 0, stable: a, candidate: b });
  expect(current.audit.map((entry) => entry.state.weight)).toEqual([0, 1, 5, 0]);
});

it("maps DynamoDB transaction contention to a CAS conflict", async () => {
  const db = mockDynamo();
  const store = dynamoPointerStore("local", "local-table", key, db.client);
  const current = await store.compareAndSwap(0, rollout, change);
  const original = db.send.getMockImplementation()!;
  db.send.mockImplementation((command) => {
    if (command instanceof TransactWriteItemsCommand) {
      throw Object.assign(new Error("transaction conflict"), {
        name: "TransactionCanceledException",
        CancellationReasons: [{ Code: "TransactionConflict" }],
      });
    }
    return original(command);
  });
  await expect(store.compareAndSwap(1, { ...rollout, weight: 5 }, guard)).rejects.toBeInstanceOf(
    PointerConflict,
  );
  expect(await store.read()).toEqual(current);
});

it("preserves every accepted legacy audit string and large host cohort", async () => {
  using temp = tempDirectory("od-pointer-legacy-size-");
  const file = join(temp.path, "pointer.json");
  const hosts = Array.from({ length: 129 }, (_, index) => index.toString(16).padStart(64, "0"));
  const legacy = {
    schema: 1,
    active: a,
    audit: [{ from: null, to: a, at: change.at, actor: "x".repeat(513), reason: "", hosts }],
  };
  await writeFile(file, JSON.stringify(legacy));
  const store = new FilePointerStore(temp.path, key);
  await store.migrate(1);
  const projected = await store.read();
  expect(projected.audit[0]).toMatchObject({ actor: legacy.audit[0]!.actor, reason: "" });
  expect(projected.hostFingerprint).toEqual(hosts);
  await store.migrate(1, true);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(legacy);
  const killed = await store.compareAndSwap(
    1,
    { ...readState(projected, true), kill: true },
    guard,
  );
  expect(await store.read()).toEqual(killed);
  await expect(
    store.compareAndSwap(2, rollout, { ...change, actor: "x".repeat(513) }),
  ).rejects.toThrow("Invalid release pointer audit");
});

it("rejects inconsistent audit histories and scope mismatches", async () => {
  using temp = tempDirectory("od-pointer-scope-");
  const store = new FilePointerStore(temp.path, key);
  const pointer = await store.compareAndSwap(0, rollout, change);
  expect(() => readPointer({ ...pointer, generation: 2 }, key)).toThrow(
    /Invalid release pointer identity|Release pointer and audit disagree/,
  );
  expect(() => readPointer({ ...pointer, weight: 99 }, key)).toThrow(
    /Invalid release pointer identity|Release pointer and audit disagree/,
  );
  expect(() => readPointer({ ...pointer, audit: [] }, key)).toThrow(
    /Invalid release pointer identity|Release pointer and audit disagree/,
  );
  await expect(
    new FilePointerStore(temp.path, { ...key, environment: "other" }).read(),
  ).rejects.toThrow("Invalid release pointer identity");
});

it("uses distinct DynamoDB scope keys and conditionally creates journal rows", async () => {
  const db = mockDynamo();
  const store = dynamoPointerStore("local", "local-table", key, db.client);
  const other = dynamoPointerStore(
    "local",
    "local-table",
    { ...key, environment: "other" },
    db.client,
  );
  await store.compareAndSwap(0, rollout, change);
  expect(await other.read()).toMatchObject({ generation: 0, stable: "b4" });
  const old = structuredClone(db.items);
  db.items.set("local#motion/audit#0000000000000002", {
    payload: { S: "existing immutable audit" },
  });
  await expect(store.compareAndSwap(1, rollout, change)).rejects.toBeInstanceOf(PointerConflict);
  expect(db.items.get("local#motion/current")).toEqual(old.get("local#motion/current"));
  expect(db.items.get("local#motion/audit#0000000000000002")).toEqual({
    payload: { S: "existing immutable audit" },
  });
});

type Item = Record<string, AttributeValue>;

function mockDynamo() {
  const items = new Map<string, Item>();
  const itemKey = (item: Item) => `${item.pk?.S}/${item.sk?.S}`;
  const send = vi.fn<
    (command: GetItemCommand | QueryCommand | TransactWriteItemsCommand) => unknown
  >((command: GetItemCommand | QueryCommand | TransactWriteItemsCommand) => {
    if (command instanceof GetItemCommand) {
      if (!command.input.ConsistentRead) throw new Error("Expected a consistent read");
      return { Item: structuredClone(items.get(itemKey(command.input.Key!))) };
    }
    if (command instanceof QueryCommand) {
      if (!command.input.ConsistentRead) throw new Error("Expected a consistent read");
      const values = command.input.ExpressionAttributeValues!;
      const entries = [...items.values()]
        .filter(
          (item) =>
            item.pk?.S === values[":pk"]?.S &&
            item.sk!.S! >= values[":first"]!.S! &&
            item.sk!.S! <= values[":last"]!.S! &&
            (!command.input.ExclusiveStartKey ||
              item.sk!.S! > command.input.ExclusiveStartKey.sk!.S!),
        )
        .toSorted((left, right) => left.sk!.S!.localeCompare(right.sk!.S!));
      return {
        Items: structuredClone(entries.slice(0, 1)),
        ...(entries.length > 1 && {
          LastEvaluatedKey: { pk: entries[0]!.pk!, sk: entries[0]!.sk! },
        }),
      };
    }
    const puts = command.input.TransactItems!.map(({ Put }) => Put!);
    expect(puts).toHaveLength(2);
    for (const put of puts) {
      const existing = items.get(itemKey(put.Item!));
      const valid =
        put.ConditionExpression === "attribute_not_exists(pk)"
          ? !existing
          : put.ConditionExpression === "generation = :expected" &&
            existing?.generation?.N === put.ExpressionAttributeValues?.[":expected"]?.N;
      if (!valid)
        throw Object.assign(new Error("CAS"), {
          name: "TransactionCanceledException",
          CancellationReasons: [{ Code: "ConditionalCheckFailed" }],
        });
    }
    for (const put of puts) items.set(itemKey(put.Item!), structuredClone(put.Item!));
    return {};
  });
  return { client: { send } as unknown as Pick<DynamoDBClient, "send">, items, send };
}
