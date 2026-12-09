import { json } from "./lib/contract-index.ts";
import { compareHttpShadow } from "./lib/http-shadow.ts";

const [base, head, baseCommit, headCommit, executable, ...extra] = process.argv.slice(2);
if (!base || !head || !baseCommit || !headCommit || !executable || extra.length)
  throw new Error(
    "Usage: check-http-shadow.ts <base.json> <head.json> <base-commit> <head-commit> <oasdiff>",
  );
process.stdout.write(json(compareHttpShadow(base, head, baseCommit, headCommit, executable)));
