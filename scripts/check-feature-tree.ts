import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { repositoryFiles } from "./lib/contract-index.ts";
import { githubStepSummary, harnessBaseRef, runningInCi } from "./lib/env.ts";
import { validateFeatureTree } from "../registry/feature-tree.ts";

const path = "registry/feature-tree.json";
if (runningInCi && !harnessBaseRef) throw new Error("Missing HARNESS_BASE_REF");
const baseRef =
  harnessBaseRef ||
  execFileSync("git", ["merge-base", "HEAD", "origin/main"], { encoding: "utf8" }).trim();
const base = repositoryFiles(process.cwd(), baseRef);
const candidate = repositoryFiles(process.cwd(), runningInCi ? "HEAD" : undefined);
function read(repo: ReturnType<typeof repositoryFiles>): unknown {
  return JSON.parse(repo.read(path).toString()) as unknown;
}
const previous = base.files.includes(path)
  ? read(base)
  : { schemaVersion: 1, parentDeny: "deny-descendants", nodes: [], tombstones: [] };
const warnings = validateFeatureTree(
  read(candidate),
  previous,
  new Date().toISOString().slice(0, 10),
);
for (const warning of warnings) console.warn(warning);
if (runningInCi && githubStepSummary && warnings.length)
  appendFileSync(
    githubStepSummary,
    `\n### Feature tree overdue nodes\n\n- ${warnings.join("\n- ")}\n`,
  );
console.log("Validated feature tree");
