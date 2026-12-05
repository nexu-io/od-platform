#!/usr/bin/env node
// Lint scope check: Oxlint checks every tracked file under the root `.oxlintrc.json` alone. Fails
// on nested Oxlint config files, `.eslintignore`, and tracked files that an ignore rule matches
// (see scripts/lib/lint-scope.ts and docs/harness.md).
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { lintScopeViolations } from "./lib/lint-scope.ts";

const root = resolve(import.meta.dirname, "..");
const lsFiles = (...args: string[]) =>
  execFileSync("git", ["ls-files", "-z", ...args], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);

const violations = lintScopeViolations({
  tracked: lsFiles(),
  ignoredTracked: lsFiles("--cached", "--ignored", "--exclude-standard"),
});
if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  process.exit(1);
}
console.log("lint scope: OK (only the root .oxlintrc.json, no ignored tracked files)");
