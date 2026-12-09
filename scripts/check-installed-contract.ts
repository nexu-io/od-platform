import { readFileSync } from "node:fs";
import { json } from "./lib/contract-index.ts";
import { verifyInstalledContract } from "./lib/installed-contract.ts";

const [name, approval, tarball, installed, ...extra] = process.argv.slice(2);
if (!name || !approval || !tarball || !installed || extra.length)
  throw new Error(
    "Usage: check-installed-contract.ts <package-name> <approved-package.json> <tarball> <installed-package-dir>",
  );
const bytes = readFileSync(approval);
const identity: unknown = JSON.parse(bytes.toString());
if (!bytes.equals(Buffer.from(json(identity))))
  throw new Error("Noncanonical approved package identity");
console.log(verifyInstalledContract(name, identity, tarball, installed));
