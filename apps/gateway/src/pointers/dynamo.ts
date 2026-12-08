import {
  DynamoDBClient,
  GetItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  type AttributeValue,
  type QueryCommandInput,
} from "@aws-sdk/client-dynamodb";
import { isRecord } from "../../../../registry/motion-delivery.ts";
import {
  advancePointer,
  checkKey,
  initialPointer,
  PointerConflict,
  readPointer,
  type AuditChange,
  type PointerKey,
  type PointerStore,
  type ReleaseState,
} from "./model.ts";

type Item = Record<string, AttributeValue>;

function auditKey(generation: number) {
  return `audit#${String(generation).padStart(16, "0")}`;
}

function payload(item: Item) {
  const text = item.payload?.S;
  if (typeof text !== "string") throw new Error("Missing release pointer payload");
  return JSON.parse(text) as unknown;
}

class DynamoPointerStore implements PointerStore {
  readonly client: Pick<DynamoDBClient, "send">;
  readonly table: string;
  readonly key: PointerKey;

  constructor(client: Pick<DynamoDBClient, "send">, table: string, key: PointerKey) {
    checkKey(key);
    this.client = client;
    this.table = table;
    this.key = key;
  }

  private itemKey(sk: string): Item {
    return { pk: { S: `${this.key.environment}#${this.key.app}` }, sk: { S: sk } };
  }

  async read() {
    const { Item } = await this.client.send(
      new GetItemCommand({
        TableName: this.table,
        Key: this.itemKey("current"),
        ConsistentRead: true,
      }),
    );
    if (!Item) return initialPointer(this.key);
    const record = payload(Item);
    const generation = Number(Item.generation?.N);
    if (
      !isRecord(record) ||
      !Number.isSafeInteger(generation) ||
      generation <= 0 ||
      record.generation !== generation
    )
      throw new Error("Invalid DynamoDB pointer generation");
    const audit: unknown[] = [];
    let cursor: QueryCommandInput["ExclusiveStartKey"];
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.table,
          ConsistentRead: true,
          KeyConditionExpression: "pk = :pk AND sk BETWEEN :first AND :last",
          ExpressionAttributeValues: {
            ":pk": this.itemKey("current").pk!,
            ":first": { S: auditKey(1) },
            ":last": { S: auditKey(generation) },
          },
          ...(cursor && { ExclusiveStartKey: cursor }),
        }),
      );
      for (const entry of page.Items ?? []) {
        if (entry.sk?.S !== auditKey(audit.length + 1))
          throw new Error("Invalid DynamoDB audit key");
        audit.push(payload(entry));
      }
      cursor = page.LastEvaluatedKey;
    } while (cursor && Object.keys(cursor).length);
    return readPointer({ ...record, audit }, this.key);
  }

  async compareAndSwap(expected: number, state: ReleaseState, change: AuditChange) {
    const next = advancePointer(await this.read(), expected, state, change);
    const { audit, ...record } = next;
    try {
      await this.client.send(
        new TransactWriteItemsCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.table,
                Item: {
                  ...this.itemKey("current"),
                  generation: { N: String(next.generation) },
                  payload: { S: JSON.stringify(record) },
                },
                ConditionExpression:
                  expected === 0 ? "attribute_not_exists(pk)" : "generation = :expected",
                ...(expected !== 0 && {
                  ExpressionAttributeValues: { ":expected": { N: String(expected) } },
                }),
              },
            },
            {
              Put: {
                TableName: this.table,
                Item: {
                  ...this.itemKey(auditKey(next.generation)),
                  payload: { S: JSON.stringify(audit.at(-1)) },
                },
                ConditionExpression: "attribute_not_exists(pk)",
              },
            },
          ],
        }),
      );
    } catch (error) {
      if (
        isRecord(error) &&
        error.name === "TransactionCanceledException" &&
        Array.isArray(error.CancellationReasons) &&
        error.CancellationReasons.some(
          (reason: unknown) =>
            isRecord(reason) &&
            (reason.Code === "ConditionalCheckFailed" || reason.Code === "TransactionConflict"),
        )
      )
        throw new PointerConflict();
      throw error;
    }
    return next;
  }
}

export function dynamoPointerStore(
  region: string,
  table: string,
  key: PointerKey,
  client: Pick<DynamoDBClient, "send"> = new DynamoDBClient({ region }),
) {
  return new DynamoPointerStore(client, table, key);
}
