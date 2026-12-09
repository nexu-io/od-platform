import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { candidateCiMetadata } from "./lib/candidate-source.ts";
import { candidateDeliveries, sharedProducerChanged } from "./lib/candidate-delivery.ts";
import { json, repositoryFiles, verifySourceIndex } from "./lib/contract-index.ts";
import { releaseSource } from "./lib/contract-release.ts";

const root = resolve(import.meta.dirname, "..");
const [command, commit, run, attempt, input, ...extra] = process.argv.slice(2);
const fullCommit = commit && /^[a-f0-9]{40}$/.test(commit);
const eligible = command === "eligible" && fullCommit && run === undefined;
const metadata =
  command === "metadata" &&
  fullCommit &&
  run &&
  attempt &&
  input &&
  !extra.length &&
  [run, attempt].every((id) => /^[1-9][0-9]*$/.test(id));
if (!eligible && !metadata)
  throw new Error(
    "Usage: contract-candidate-source.ts eligible <full-commit> | metadata <full-commit> <run-id> <attempt> <api-dir>",
  );
const source = releaseSource(root, commit!);
if (source.commit !== commit) throw new Error("Candidate source must match the exact commit");
function parseJson(contents: string, path: string): unknown {
  try {
    return JSON.parse(contents) as unknown;
  } catch (cause) {
    throw new Error(`Invalid candidate JSON at ${path}`, { cause });
  }
}
const previous = verifySourceIndex(repositoryFiles(root, `${source.commit}^1`));
if (eligible) {
  console.log(sharedProducerChanged(previous, source.index));
} else {
  const api = Object.fromEntries(
    ["run", "jobs", "checks", "rules", "pulls"].map((key) => {
      const path = join(input!, `${key}.json`);
      return [key, parseJson(readFileSync(path, "utf8"), path)];
    }),
  );
  const files = repositoryFiles(root, source.commit);
  const read = (name: string) => parseJson(files.read(name).toString(), name);
  const ci = candidateCiMetadata(source.commit, Number(run), Number(attempt), api);
  const deliveries = candidateDeliveries(
    previous,
    source.index,
    read("registry/contract-delivery.json"),
    read("registry/feature-tree.json"),
    ci.mergeAt,
  );
  process.stdout.write(json({ ...ci, deliveries }));
}
