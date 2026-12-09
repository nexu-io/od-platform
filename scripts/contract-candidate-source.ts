import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { candidateCiMetadata } from "./lib/candidate-source.ts";
import { json } from "./lib/contract-index.ts";
import { releaseSource } from "./lib/contract-release.ts";

const root = resolve(import.meta.dirname, "..");
const [commit, run, attempt, input, ...extra] = process.argv.slice(2);
if (
  !commit ||
  !run ||
  !attempt ||
  !input ||
  extra.length ||
  !/^[a-f0-9]{40}$/.test(commit) ||
  [run, attempt].some((id) => !/^[1-9][0-9]*$/.test(id))
)
  throw new Error("Usage: contract-candidate-source.ts <full-commit> <run-id> <attempt> <api-dir>");
const source = releaseSource(root, commit);
const api = Object.fromEntries(
  ["run", "jobs", "checks", "rules", "pulls"].map((key) => [
    key,
    JSON.parse(readFileSync(join(input, `${key}.json`), "utf8")) as unknown,
  ]),
);
process.stdout.write(json(candidateCiMetadata(source.commit, Number(run), Number(attempt), api)));
