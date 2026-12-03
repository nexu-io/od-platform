#!/usr/bin/env node
// File size budget (harness rule): new code must stay small enough for people and
// agents to read in one go. od-platform starts with no baseline, so every file must
// fit. od-harness will take this check over in A3.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const SOURCE_LIMIT = 800;
const LARGE_LIMIT = 1500; // tests and stylesheets
// Generated API snapshots (scripts/check-api.mjs) mirror the built declarations and are
// reviewed as diffs, so they cannot be split by hand.
const GENERATED = /^packages\/[^/]+\/api\/[^/]+\.api\.d\.ts$/;

const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx", "*.mjs", "*.css"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((file) => file && !GENERATED.test(file));

const failures = [];
for (const file of files) {
  const lines = readFileSync(file, "utf8").split("\n").length;
  const limit = /\.test\.tsx?$|\.css$/.test(file) ? LARGE_LIMIT : SOURCE_LIMIT;
  if (lines > limit) failures.push(`${file}: ${lines} lines (limit ${limit})`);
}

if (failures.length > 0) {
  console.error("File size budget exceeded. Split the file into smaller modules:");
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`File size budget OK (${files.length} files checked).`);
