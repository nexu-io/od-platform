import { readFileSync } from "node:fs";
import { readEvidenceJson, verifyConsumerProducer } from "./lib/consumer-producer.ts";

const [receipt, approval, index, candidate, ...extra] = process.argv.slice(2);
if (!receipt || !approval || !index || candidate === "" || extra.length)
  throw new Error(
    "Usage: check-consumer-receipt.ts <consumer.json> <approved-producer.json> <index.json> [candidate.json]",
  );
verifyConsumerProducer(
  readFileSync(receipt),
  readEvidenceJson(readFileSync(approval), "approved producer"),
  readFileSync(index),
  candidate ? readFileSync(candidate) : undefined,
);
console.log(
  "Producer evidence is consistent; source authorization and actual consumer build verification are separate.",
);
