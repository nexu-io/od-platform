import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  ConditionalCheckFailedException,
} from "@aws-sdk/client-dynamodb";
import type { ConsentRecord, StatisticsConsentStore } from "./statistics-consent.ts";
import { choiceLifetimeMs, clockSkewMs } from "./statistics-consent-keys.ts";

export function dynamoStatisticsConsent(
  client: DynamoDBClient,
  table: string,
): StatisticsConsentStore {
  return {
    async read(key, signal) {
      const { Item } = await client.send(
        new GetItemCommand({
          TableName: table,
          Key: { subject: { S: key } },
          ConsistentRead: true,
        }),
        { abortSignal: signal },
      );
      if (!Item) return;
      const revision = Item.revision?.S;
      const granted = Item.granted?.BOOL;
      const expiresAt = Number(Item.expiresAt?.N);
      const deleteAfter = Number(Item.deleteAfter?.N);
      if (
        Item.subject?.S !== key ||
        !revision ||
        !/^[A-Za-z0-9_-]{43}$/u.test(revision) ||
        typeof granted !== "boolean" ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= 0 ||
        !Number.isSafeInteger(deleteAfter) ||
        deleteAfter * 1000 < expiresAt + choiceLifetimeMs + 2 * clockSkewMs
      )
        throw new Error("Invalid statistics consent record");
      return { revision, granted, expiresAt, deleteAfter };
    },
    async compareAndSet(key, expected, value: ConsentRecord, signal) {
      try {
        await client.send(
          new PutItemCommand({
            TableName: table,
            Item: {
              subject: { S: key },
              revision: { S: value.revision },
              granted: { BOOL: value.granted },
              expiresAt: { N: String(value.expiresAt) },
              deleteAfter: { N: String(value.deleteAfter) },
            },
            ConditionExpression:
              expected === undefined ? "attribute_not_exists(#subject)" : "#revision = :expected",
            ExpressionAttributeNames:
              expected === undefined ? { "#subject": "subject" } : { "#revision": "revision" },
            ...(expected !== undefined && {
              ExpressionAttributeValues: { ":expected": { S: expected } },
            }),
          }),
          { abortSignal: signal },
        );
        return true;
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) return false;
        throw error;
      }
    },
  };
}
