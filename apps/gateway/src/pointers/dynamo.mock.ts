import {
  GetItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  type AttributeValue,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import { expect, vi } from "vitest";

type Item = Record<string, AttributeValue>;

export function mockDynamo() {
  const items = new Map<string, Item>();
  const key = (item: Item) => `${item.pk?.S}/${item.sk?.S}`;
  const send = vi.fn<
    (command: GetItemCommand | QueryCommand | TransactWriteItemsCommand) => unknown
  >((command: GetItemCommand | QueryCommand | TransactWriteItemsCommand) => {
    if (command instanceof GetItemCommand) {
      expect(command.input.ConsistentRead).toBe(true);
      return { Item: structuredClone(items.get(key(command.input.Key!))) };
    }
    if (command instanceof QueryCommand) {
      expect(command.input.ConsistentRead).toBe(true);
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
        .toSorted((a, b) => a.sk!.S!.localeCompare(b.sk!.S!));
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
      const existing = items.get(key(put.Item!));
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
    for (const put of puts) items.set(key(put.Item!), structuredClone(put.Item!));
    return {};
  });
  return { client: { send } as unknown as Pick<DynamoDBClient, "send">, items, send };
}
