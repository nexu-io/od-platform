import { readFileSync } from "node:fs";
import { json } from "./lib/contract-index.ts";
import { verifyNpmConsumption } from "./lib/npm-consumption.ts";

const [root, name, approval, mode, tarball, ...extra] = process.argv.slice(2);
if (!root || !name || !approval || !mode || !tarball || extra.length)
  throw new Error(
    "Usage: check-npm-consumption.ts <consumer-root> <package-name> <approved-package.json> <mode> <tarball>",
  );
process.stdout.write(
  json(
    verifyNpmConsumption(
      root,
      name,
      JSON.parse(readFileSync(approval, "utf8")) as unknown,
      mode,
      tarball,
    ),
  ),
);
