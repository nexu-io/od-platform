#!/usr/bin/env node
// API guard for the published packages. The contract is additive-only: once published,
// exports and the shapes behind them never change or disappear (docs/contract.md, "Versioning").
//
// Three checks, both in `pnpm check` and CI:
// 1. Snapshot. The declarations tsdown built must match the committed snapshots in
//    `packages/*/api/`, so every API change shows up in review. `pnpm api:update` rewrites them.
// 2. Base. Compared with the snapshots on the base commit, nothing may be removed or changed;
//    only additions pass under the rules in scripts/lib/api-diff.ts. `--update` refuses to
//    write a snapshot that breaks the base.
// 3. Publication. npm is authoritative because a release tag exists before the packages are published.
//
// Usage: node scripts/check-api.ts [--update] [--base <commit> | --merge-base <ref>]
//   --base <commit>     compare with the snapshots at <commit>. CI passes `$HARNESS_BASE_REF`
//                       from od-harness's gates.yml: the PR base, the merge-queue base or the
//                       previous commit of a push, and `HEAD` when there is none (a first push),
//                       which skips the check. An unknown commit fails (fetch the full history).
//   --merge-base <ref>  compare with the snapshots at `git merge-base HEAD <ref>`; local runs
//                       use origin/main. Skipped with a warning when there is no merge base.
// A missing or empty value, an unknown option or both bases at once exits 2 (lib/api-args.ts).
// A base without snapshots (from before they existed) skips the base check.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { format, type FormatConfig } from "oxfmt";
import { resolveMovedTypes } from "./lib/api-moved-types.ts";
import { USAGE, parseApiArgs } from "./lib/api-args.ts";
import { apiOf, compareApis, splitStatements, type Api } from "./lib/api-diff.ts";
import { checkPublishedApi } from "./lib/published-api.ts";
import { entrySnapshotName, sharedApiConfig } from "./lib/shared-api-config.ts";

type Entry = {
  entry: string;
  declarations: string;
  sources: string;
  parts: { snapshot: string; title?: string; match?: (file: string) => boolean }[];
};
type Snapshot = { snapshot: string; text: string };
type Base = { skip: string } | { error: string } | { sha: string; label: string };

/**
 * One snapshot per entry point. An entry whose formatted declarations would pass the file
 * size budget (800 lines) is split into parts by the source module each declaration comes
 * from; the first part also takes anything it cannot place.
 */
let args;
try {
  args = parseApiArgs(process.argv.slice(2));
} catch (error) {
  console.error(`check-api: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
  process.exit(2);
}
const ENTRIES: Entry[] = sharedApiConfig(process.cwd()).flatMap((pkg) => {
  const root = `packages/${pkg.directory}`;
  return pkg.entries.map((configured) => {
    const { subpath, stem, sources } = configured;
    const entry =
      subpath === "."
        ? `@opendesignai/${pkg.directory}`
        : `@opendesignai/${pkg.directory}/${subpath.slice(2)}`;
    const snapshot = `${root}/api/${entrySnapshotName(pkg, configured)}`;
    const parts =
      pkg.directory === "contracts" && subpath === "."
        ? [
            {
              snapshot,
              title: "declarations from src/ outside src/capabilities/",
            },
            {
              snapshot: `${root}/api/contracts-capabilities.api.d.ts`,
              title: "declarations from src/capabilities/",
              match: (file: string) => file.startsWith("packages/contracts/src/capabilities/"),
            },
          ]
        : [{ snapshot }];
    return {
      entry,
      declarations: `${root}/dist/${stem}.d.ts`,
      sources: `${root}/${sources}`,
      parts,
    };
  });
});
/**
 * Packages renamed before their first publication. Snapshots on a base from before the rename
 * spell the old names; the base is read under the new ones, so every declaration is still
 * compared. Remove an entry once no base predates its rename.
 */
const RENAMED_PACKAGES: [string, string][] = [
  ["@open-design/contracts", "@opendesignai/contracts"],
  ["@open-design/shell-sdk", "@opendesignai/shell-sdk"],
];
const API_DIRS = [...new Set(ENTRIES.flatMap((e) => e.parts.map((p) => dirname(p.snapshot))))];
const SNAPSHOT_FILE = /\.api\.d\.ts$/;

let failed = false;

const built = new Map<string, { parts: Snapshot[]; api: Api }>();
for (const entry of ENTRIES) {
  if (!existsSync(entry.declarations)) {
    console.error(`${entry.entry}: ${entry.declarations} not built. Run \`pnpm build\` first.`);
    failed = true;
    continue;
  }
  const parts = await renderEntry(entry);
  built.set(entry.entry, { parts, api: apiOf(parts.map((part) => part.text).join("\n")) });
}
if (failed) process.exit(1);

const committedFiles = listSnapshots((dir) => (existsSync(dir) ? readdirSync(dir) : []));
const committed = readApis(committedFiles, (file) => readFileSync(file, "utf8"));
const expected = new Set([...built.values()].flatMap(({ parts }) => parts.map((p) => p.snapshot)));
const stale = [...built.values()]
  .flatMap(({ parts }) => parts)
  .filter(
    (part) => !existsSync(part.snapshot) || readFileSync(part.snapshot, "utf8") !== part.text,
  );
const stray = committedFiles.filter((file) => !expected.has(file));

const comparisonBase = resolveBase(args);
const breaking = checkBase(comparisonBase);
if ("error" in comparisonBase) process.exit(1);
try {
  const report = await checkPublishedApi(process.cwd());
  for (const pkg of report.packages) {
    const label = `${pkg.baseline.name}@${pkg.baseline.version}`;
    if (pkg.breaking.length) {
      console.error(`API published baseline check failed against ${label}:
  ${pkg.breaking.join("\n  ")}`);
      breaking.push(...pkg.breaking);
    } else {
      console.log(`API published baseline check: no breaking changes against ${label}.`);
    }
  }
} catch (error) {
  const message = `API published baseline check failed: ${error instanceof Error ? error.message : String(error)}`;
  console.error(message);
  breaking.push(message);
}

if (args.update) {
  if (breaking.length > 0) {
    console.error("Not writing the API snapshots: the change breaks the published API.");
    console.error("Add a new optional field, method or capability major instead.");
    process.exit(1);
  }
  for (const part of stale) {
    mkdirSync(dirname(part.snapshot), { recursive: true });
    writeFileSync(part.snapshot, part.text);
    console.log(`wrote ${part.snapshot}`);
  }
  for (const file of stray) {
    rmSync(file);
    console.log(`removed ${file}`);
  }
  summarize("  ");
  if (stale.length === 0 && stray.length === 0) console.log("API snapshots already up to date.");
  process.exit(0);
}

if (stale.length > 0 || stray.length > 0) {
  failed = true;
  for (const part of stale) console.error(`${part.snapshot} differs from the built declarations`);
  for (const file of stray) console.error(`${file} is not produced by any entry point`);
  summarize("  ");
  console.error("If the change is intended, run `pnpm api:update` and commit the snapshots.");
} else {
  console.log(`API matches the snapshots (${expected.size} files).`);
}
if (breaking.length > 0) failed = true;
process.exit(failed ? 1 : 0);

/** Prints, per entry, what the build adds to or breaks in the committed snapshots. */
function summarize(indent: string) {
  for (const [entry, { api }] of built) {
    const base = committed.get(entry) ?? new Map();
    const comparison = compareApis(
      base,
      resolveMovedTypes(base, api, new Map([...built].map(([id, value]) => [id, value.api]))),
      entry,
    );
    const { breaking: changed, added, widened } = comparison;
    if (added.length === 0 && changed.length === 0 && widened.length === 0) continue;
    console.log(`${indent}${entry}, compared with the committed snapshot:`);
    for (const name of added) console.log(`${indent}  + ${name}`);
    for (const union of widened) console.log(`${indent}  + ${union}`);
    for (const change of changed) console.log(`${indent}  ! ${change}`);
  }
}

/** Compares the build with the snapshots at the base commit; returns the breaking changes. */
function checkBase(base: Base) {
  if ("skip" in base) {
    console.warn(`API base check skipped: ${base.skip}.`);
    return [];
  }
  if ("error" in base) {
    console.error(`API base check failed: ${base.error}.`);
    return [base.error];
  }
  const files = listSnapshots((dir) => git(["ls-tree", "--name-only", `${base.sha}:${dir}`]));
  const apis = readApis(files, (file) =>
    underCurrentNames(git(["show", `${base.sha}:${file}`]).join("\n")),
  );
  if (apis.size === 0) {
    console.warn(`API base check skipped: no API snapshots at ${base.label}.`);
    return [];
  }
  const problems = [];
  const widenings = [];
  for (const [entry, api] of apis) {
    const { breaking: changes, widened } = compareApis(
      api,
      resolveMovedTypes(
        api,
        built.get(entry)?.api ?? new Map(),
        new Map([...built].map(([id, value]) => [id, value.api])),
      ),
      entry,
    );
    problems.push(...changes.map((change) => `${entry}: ${change}`));
    widenings.push(...widened.map((union) => `${entry}: ${union}`));
  }
  if (problems.length === 0) {
    console.log(`API base check: no breaking changes against ${base.label}.`);
    for (const union of widenings) console.log(`  widened output union, allowed: ${union}`);
    return [];
  }
  console.error(`API base check: the build breaks the API published at ${base.label}:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    "  Published declarations are additive-only: add optional members, new exports or a new capability major.",
  );
  return problems;
}

function resolveBase({ base, mergeBase }: ReturnType<typeof parseApiArgs>): Base {
  if (base !== undefined) {
    if (/^0+$/.test(base)) return { skip: "the base is the null commit" };
    const [sha] = git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
    if (!sha) return { error: `base commit ${base} not found (check out with fetch-depth: 0)` };
    const [head] = git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    if (sha === head) return { skip: `the base ${base} is the commit being checked` };
    return { sha, label: `base ${sha.slice(0, 12)}` };
  }
  if (mergeBase !== undefined) {
    const [sha] = git(["merge-base", "HEAD", mergeBase]);
    if (!sha) return { skip: `no merge base with ${mergeBase} (fetch it to enable the check)` };
    return { sha, label: `the merge base with ${mergeBase} (${sha.slice(0, 12)})` };
  }
  return { skip: "no --base or --merge-base given" };
}

/** Snapshot file paths in the API directories, using `list(dir)` to read a directory. */
function listSnapshots(list: (dir: string) => string[]) {
  return API_DIRS.flatMap((dir) =>
    list(dir)
      .filter((name) => SNAPSHOT_FILE.test(name))
      .map((name) => join(dir, name)),
  ).toSorted();
}

/** A base snapshot with renamed packages spelled by their current names. */
function underCurrentNames(text: string) {
  return RENAMED_PACKAGES.reduce((out, [from, to]) => out.replaceAll(from, to), text);
}

/** Entry → API, from snapshot files (current layout, or the single-file layout before it). */
function readApis(files: string[], read: (file: string) => string) {
  const texts = new Map<string, string>();
  for (const file of files) {
    for (const { entry, text } of snapshotSections(read(file))) {
      texts.set(entry, `${texts.get(entry) ?? ""}\n${text}`);
    }
  }
  return new Map([...texts].map(([entry, text]) => [entry, apiOf(text)]));
}

function snapshotSections(text: string) {
  const header = /^\/\/ API snapshot of (@[\w.-]+\/[\w.-]+(?:\/[\w.-]+)?)/m.exec(text);
  if (!header?.[1]) return [];
  // Before the split, one file held every entry under `// ---- dist/<entry>.d.ts ----`.
  const sections = text.split(/^\/\/ ---- dist\/([\w.-]+)\.d\.ts ----$/m);
  if (sections.length === 1) return [{ entry: header[1], text }];
  const out = [];
  for (let index = 1; index < sections.length; index += 2) {
    const name = sections[index];
    out.push({
      entry: name === "index" ? header[1] : `${header[1]}/${name}`,
      text: sections[index + 1] ?? "",
    });
  }
  return out;
}

/** The entry's built declarations, split into its snapshot parts and formatted like the repo. */
async function renderEntry(entry: Entry): Promise<Snapshot[]> {
  const text = readFileSync(entry.declarations, "utf8").replace(/\/\/# sourceMappingURL=.*$/m, "");
  const index = declarationIndex(entry.sources);
  const buckets = entry.parts.map((): string[] => []);
  for (const statement of splitStatements(text)) {
    const file = statement.name ? index.get(statement.name) : undefined;
    const part = file ? entry.parts.findIndex((candidate) => candidate.match?.(file)) : -1;
    buckets[Math.max(part, 0)]!.push(statement.text);
  }
  const options = formatOptions();
  return Promise.all(
    entry.parts.map(async (part, i) => {
      const of = entry.parts.length > 1 ? `part ${i + 1} of ${entry.parts.length}, ` : "";
      const header = [
        `// API snapshot of ${entry.entry} (${of}${part.title ?? "all declarations"}).`,
        "// Generated by `pnpm api:update` from the built declarations; do not edit by hand.",
        "// CI compares the build with the snapshots on the base commit and fails on removed or",
        "// changed declarations (docs/contract.md, Versioning).",
      ].join("\n");
      const source = `${header}\n\n${buckets[i]!.join("\n")}\n`;
      const { code, errors } = await format(part.snapshot, source, options);
      if (errors.length > 0) {
        throw new Error(`${part.snapshot}: ${errors.map((error) => error.message).join("; ")}`);
      }
      return { snapshot: part.snapshot, text: code };
    }),
  );
}

/** Declared name → source file, for placing declarations into snapshot parts. */
function declarationIndex(dir: string) {
  const declaration =
    /^(export\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|type|interface|class|enum)\s+([A-Za-z_$][\w$]*)/gm;
  const exported = new Map<string, string>();
  const local = new Map<string, string>();
  for (const file of sourceFiles(dir)) {
    for (const match of readFileSync(file, "utf8").matchAll(declaration)) {
      const target = match[1] ? exported : local;
      const name = match[2]!;
      if (!target.has(name)) target.set(name, file);
    }
  }
  return new Map([...local, ...exported]);
}

function sourceFiles(dir: string): string[] {
  if (!statSync(dir).isDirectory()) throw new Error(`${dir} is not a directory`);
  const directories = new Set([dir]);
  const files = new Set<string>();
  for (const cwd of directories) {
    for (const entry of globSync(["**/*.{ts,tsx}", "**/.*"], { cwd, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isDirectory()) {
        // Globstars skip dot directories, so scan each one from its own root.
        if (entry.name.startsWith(".")) directories.add(path);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        files.add(path);
      }
    }
  }
  return [...files].toSorted();
}

/** The repository's oxfmt settings, so `pnpm format:check` accepts the snapshots as written. */
function formatOptions(): FormatConfig {
  const {
    $schema: _schema,
    ignorePatterns: _ignore,
    ...options
  } = JSON.parse(readFileSync(".oxfmtrc.json", "utf8")) as FormatConfig & {
    $schema?: string;
    ignorePatterns?: string[];
  };
  return options;
}

/** Output lines of a git command; empty when it fails. */
function git(gitArgs: string[]) {
  try {
    return execFileSync("git", gitArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter(Boolean);
  } catch {
    // fail-open: callers decide whether an unavailable ref or snapshot can be skipped.
    return [];
  }
}
