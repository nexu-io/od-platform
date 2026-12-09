import { readFileSync } from "node:fs";
import { json } from "./lib/contract-index.ts";
import { readEvidenceJson } from "./lib/consumer-producer.ts";
import { verifyConsumerBuild } from "./lib/consumer-build.ts";

const [receipt, approval, index, measurements, candidate, ...extra] = process.argv.slice(2);
if (!receipt || !approval || !index || !measurements || candidate === "" || extra.length)
  throw new Error(
    "Usage: check-consumer-build.ts <consumer.json> <trusted-approval.json> <release-index.json> <build-measurements.json> [candidate.json]",
  );
process.stdout.write(
  json(
    verifyConsumerBuild(
      readFileSync(receipt),
      readEvidenceJson(readFileSync(approval), "approved build"),
      readFileSync(index),
      readEvidenceJson(readFileSync(measurements), "build measurements"),
      candidate ? readFileSync(candidate) : undefined,
    ),
  ),
);
