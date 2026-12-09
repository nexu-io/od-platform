import { readFileSync } from "node:fs";
import { verifyInstalledContract } from "./lib/installed-contract.ts";

const [name, approval, tarball, installed, ...extra] = process.argv.slice(2);
if (!name || !approval || !tarball || !installed || extra.length)
  throw new Error(
    "Usage: check-installed-contract.ts <package-name> <approved-package.json> <tarball> <installed-package-dir>",
  );
console.log(
  verifyInstalledContract(
    name,
    JSON.parse(readFileSync(approval, "utf8")) as unknown,
    tarball,
    installed,
  ),
);
