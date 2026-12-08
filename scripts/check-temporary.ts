import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, readFileSync } from "node:fs";
import { readTemporaryRegistry } from "../registry/temporary-schema.ts";
import { githubStepSummary, harnessBaseRef, runningInCi } from "./lib/env.ts";
import {
  checkTemporary,
  lintConfig,
  overridePatterns,
  temporaryRegistry,
} from "./lib/temporary-check.ts";

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function paths(...args: string[]): Set<string> {
  return new Set(
    git(...args)
      .split("\0")
      .filter(Boolean),
  );
}

function read(file: string): string {
  return readFileSync(file, "utf8");
}

function run() {
  const args = process.argv.slice(2);
  const audit = args.length === 1 && args[0] === "--all";
  if (args.length > 0 && !audit) throw new Error("Usage: node scripts/check-temporary.ts [--all]");
  if (!audit && runningInCi && !harnessBaseRef)
    throw new Error("CI requires the trusted HARNESS_BASE_REF supplied by od-harness");
  if (runningInCi && git("diff", "--name-only", "-z", "HEAD", "--"))
    throw new Error("CI tracked working tree differs from HEAD");
  const base =
    !audit &&
    harnessBaseRef &&
    git("rev-parse", "--verify", "--end-of-options", `${harnessBaseRef}^{commit}`).trim();
  const head = runningInCi ? ["HEAD"] : [];
  const files = runningInCi
    ? paths("ls-tree", "-r", "--name-only", "-z", "HEAD")
    : paths("ls-files", "--cached", "--others", "--exclude-standard", "-z");
  for (const file of files) {
    if (!existsSync(file) || !lstatSync(file).isFile()) files.delete(file);
  }
  for (const file of [temporaryRegistry, lintConfig]) {
    if (!files.has(file)) throw new Error(`Missing repository file: ${file}`);
  }
  const changed = base
    ? paths("diff", "--no-renames", "--name-only", "-z", base, ...head, "--")
    : files;
  if (base && !runningInCi) {
    for (const file of paths("ls-files", "--others", "--exclude-standard", "-z")) changed.add(file);
  }
  const previousExists = Boolean(base && git("ls-tree", base, "--", temporaryRegistry).trim());
  const previous =
    previousExists && base
      ? readTemporaryRegistry(JSON.parse(git("show", `${base}:${temporaryRegistry}`)))
      : [];
  const full =
    audit ||
    !base ||
    !previousExists ||
    [...changed].some(
      (file) =>
        file === ".harness/config.json" ||
        file === "scripts/check-temporary.ts" ||
        file === "scripts/lib/env.ts" ||
        file === "scripts/lib/temporary-check.ts" ||
        file === "registry/temporary-schema.ts",
    );
  const result = checkTemporary({
    items: readTemporaryRegistry(JSON.parse(read(temporaryRegistry))),
    previous,
    files,
    changed,
    full,
    today: new Date().toISOString().slice(0, 10),
    overrides: overridePatterns(JSON.parse(read(lintConfig))),
    read,
  });
  if (result.problems.length > 0) throw new Error(result.problems.join("\n"));
  const status = result.applicable
    ? "FF-10: passed"
    : "FF-10: not applicable (no relevant changes)";
  console.log(status);
  if (runningInCi && githubStepSummary) appendFileSync(githubStepSummary, `${status}\n`);
}

try {
  run();
} catch (error) {
  console.error(`FF-10: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
