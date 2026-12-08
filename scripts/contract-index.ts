import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildSourceIndex,
  json,
  repositoryFiles,
  sourceIndexPath,
  verifySourceIndex,
} from "./lib/contract-index.ts";

const root = resolve(import.meta.dirname, "..");
const [command, ref, ...rest] = process.argv.slice(2);
if (
  rest.length ||
  !["generate", "update", "check"].includes(command ?? "") ||
  (ref !== undefined && command === "update")
) {
  throw new Error(
    "Usage: node scripts/contract-index.ts generate [tag-or-commit] | update | check [tag-or-commit]",
  );
}
const repo = repositoryFiles(root, ref);

if (command === "generate") {
  process.stdout.write(json(buildSourceIndex(repo)));
} else if (command === "update") {
  writeFileSync(resolve(root, sourceIndexPath), json(buildSourceIndex(repo)));
} else {
  verifySourceIndex(repo);
  console.log("FF-33: source contract index matches producers");
}
