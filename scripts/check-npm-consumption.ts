import { readFileSync } from "node:fs";
import { json } from "./lib/contract-index.ts";
import { verifyNpmConsumption } from "./lib/npm-consumption.ts";

const [root, name, approval, mode, tarball, ...extra] = process.argv.slice(2);
if (!root || !name || !approval || !mode || !tarball || extra.length)
  throw new Error(
    "Usage: check-npm-consumption.ts <consumer-root> <package-name> <approved-package.json> <mode> <tarball>",
  );
const bytes = readFileSync(approval);
const identity: unknown = JSON.parse(bytes.toString());
if (!bytes.equals(Buffer.from(json(identity))))
  throw new Error("Noncanonical approved package identity");
process.stdout.write(json(verifyNpmConsumption(root, name, identity, mode, tarball)));
