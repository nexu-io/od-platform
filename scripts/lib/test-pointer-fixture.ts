import { MOTION_PRODUCT, TEST_MOTION_PARTITION } from "../../registry/motion-delivery.ts";
import { overlay } from "../../registry/game-test-overlay.ts";
import motionRegistry from "../../compose/registry.motion.json" with { type: "json" };
import { dirname, join, resolve } from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";

export const workflow = "build-game-test";
export const source = "a".repeat(40);
export const fixtures = resolve("scripts/fixtures/build-run");
export const publisher =
  "arn:aws:sts::186593931982:assumed-role/refly-test-od-game-artifact-publisher/fixture";

export const sharedRegistry = {
  products: [
    { name: "motion", serviceUrl: overlay.motion },
    { name: "game", serviceUrl: overlay.service },
  ],
  services: motionRegistry.services,
  sharedSessionCookies: { motion: "omm_session" },
  gameTestPartition: overlay.partition,
  appDelivery: ["game"],
  motionDelivery: "import-map",
  motionTestPartition: TEST_MOTION_PARTITION,
};

export function replaceOption(args: string[], flag: string, value?: string) {
  const index = args.indexOf(flag);
  if (index < 0) throw new Error("Missing option " + flag);
  return args.toSpliced(index, 2, ...(value === undefined ? [] : [flag, value]));
}

function archiveEnvironment(root: string, overrides: object) {
  return {
    PATH: `${root}:${fixtures}:${dirname(process.execPath)}:/usr/bin:/bin`,
    OD_RELEASE_BUILDS: "a".repeat(40) + ":42.2",
    FIXTURE_WORKFLOW: workflow,
    FIXTURE_SOURCE: source,
    FIXTURE_ROLE: publisher,
    AWS_ACCESS_KEY_ID: "fixture",
    AWS_SECRET_ACCESS_KEY: "fixture",
    AWS_SESSION_TOKEN: "fixture",
    ...overrides,
  };
}

export function fakeArchive(root: string) {
  writeFileSync(
    join(root, "aws"),
    `#!${process.execPath}
const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");
const { hash } = require("node:crypto");
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
assert.equal(option("--region"), "us-east-1");
assert.equal(option("--cli-connect-timeout"), "5");
assert.equal(option("--cli-read-timeout"), "30");
if (args.includes("get-caller-identity")) {
  console.log(process.env.FIXTURE_ROLE);
  process.exit(0);
}
const op = option("s3api");
const key = option("--key");
assert.equal(option("--expected-bucket-owner"), "186593931982");
assert.equal(option("--bucket"), "refly-test-od-gateway-assets-186593931982");
const target = path.join(__dirname, key);
fs.appendFileSync(path.join(__dirname, "calls"), op + " " + key + "\\n");
if (op === "get-object") {
  fs.copyFileSync(target, args.at(-1));
} else {
  assert.equal(op, "put-object");
  assert.equal(option("--if-none-match"), "*");
  const bytes = fs.readFileSync(option("--body"));
  assert.equal(option("--checksum-sha256"), hash("sha256", bytes, "base64"));
  if (process.env.FIXTURE_DENY || fs.existsSync(target)) {
    console.error(process.env.FIXTURE_DENY ? "(AccessDenied) PutObject" : "(PreconditionFailed) PutObject");
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes, { flag: "wx" });
}
`,
    { mode: 0o755 },
  );
  return (
    overrides = {},
    args = ["scripts/releases/game-test-archive.ts", join(root, "build"), source],
  ) =>
    spawnSync(process.execPath, args, {
      encoding: "utf8",
      env: archiveEnvironment(root, overrides),
    });
}

export async function pointerFixture(root: string, product = "game") {
  let conflict = false;
  const operations: string[] = [];
  const transactions: string[] = [];
  let current: { generation: { N: string } } | undefined;
  const audit: { pk: { S: string }; sk: { S: string } }[] = [];
  let race: { gate: PromiseWithResolvers<void>; arrivals: number } | undefined;
  const server = createServer((req, res) => {
    const operation = String(req.headers["x-amz-target"]).split(".").at(-1)!;
    operations.push(operation);
    let payload = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      payload += chunk;
    });
    req.on("end", async () => {
      if (operation === "TransactWriteItems") {
        if (race) {
          const { gate } = race;
          if (++race.arrivals === 2) {
            race = undefined;
            gate.resolve();
          }
          await gate.promise;
        }
        const [{ Put: record }, { Put: entry }] = JSON.parse(payload).TransactItems;
        const initial = record.ConditionExpression === "attribute_not_exists(pk)";
        const expected = record.ExpressionAttributeValues?.[":expected"]?.N;
        if (
          (!initial && (record.ConditionExpression !== "generation = :expected" || !expected)) ||
          entry.ConditionExpression !== "attribute_not_exists(pk)"
        ) {
          res.writeHead(400).end(JSON.stringify({ __type: "ValidationException" }));
          return;
        }
        const stale = initial ? !!current : current?.generation.N !== expected;
        const duplicate = audit.some(
          (item) => item.pk.S === entry.Item.pk.S && item.sk.S === entry.Item.sk.S,
        );
        if (conflict || stale || duplicate) {
          res.writeHead(400, { "Content-Type": "application/x-amz-json-1.0" });
          res.end(
            JSON.stringify({
              __type: "TransactionCanceledException",
              CancellationReasons: [conflict || stale, duplicate].map((failed) => ({
                Code: failed ? "ConditionalCheckFailed" : "None",
              })),
            }),
          );
          return;
        }
        transactions.push(payload);
        current = record.Item;
        audit.push(entry.Item);
      }
      res.writeHead(200, { "Content-Type": "application/x-amz-json-1.0" });
      res.end(
        JSON.stringify(
          operation === "GetItem"
            ? { Item: current }
            : operation === "Query"
              ? { Items: audit }
              : {},
        ),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local DynamoDB endpoint");
  const env = archiveEnvironment(root, {
    FIXTURE_WORKFLOW: "build-test-app",
    FIXTURE_ROLE: publisher.replace(
      "game-artifact",
      product === MOTION_PRODUCT ? "motion-pointer" : "release-pointers",
    ),
    AWS_ENDPOINT_URL_DYNAMODB: "http://127.0.0.1:" + address.port,
  });
  const run = (command: string[], overrides = {}) =>
    promisify(execFile)(process.execPath, command, {
      env: { ...env, ...overrides },
      timeout: 5000,
    });
  return {
    run,
    operations,
    transactions,
    raceNextTwoWrites() {
      race = { gate: Promise.withResolvers<void>(), arrivals: 0 };
    },
    conflict() {
      conflict = true;
    },
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}
