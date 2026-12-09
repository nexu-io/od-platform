import { readFileSync } from "node:fs";
import { json } from "./lib/contract-index.ts";
import { verifyConsumerBuild } from "./lib/consumer-build.ts";

const [receipt, approval, index, measurements, candidate, ...extra] = process.argv.slice(2);
if (!receipt || !approval || !index || !measurements || extra.length)
  throw new Error(
    "Usage: check-consumer-build.ts <consumer.json> <trusted-approval.json> <release-index.json> <build-measurements.json> [candidate.json]",
  );
process.stdout.write(
  json(
    verifyConsumerBuild(
      readFileSync(receipt),
      JSON.parse(readFileSync(approval, "utf8")) as unknown,
      readFileSync(index),
      JSON.parse(readFileSync(measurements, "utf8")) as unknown,
      candidate ? readFileSync(candidate) : undefined,
    ),
  ),
);
