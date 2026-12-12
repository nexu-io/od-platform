import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { checkCompatibility } from "./compat-baseline.ts";

const read = (file: string) => readFileSync(file, "utf8");
const ci = read(".github/workflows/ci.yml");
const matrix = read(".github/workflows/compat-matrix.yml");
const pins = JSON.parse(read("compose/compat-matrix.json"));
const current = JSON.parse(read("compose/motion-pin.json"));
const check = (workflow = ci, legacy = matrix) =>
  checkCompatibility(parse(workflow), parse(legacy), pins, current);

it("keeps the offline and legacy coverage", () => {
  expect(() => check()).not.toThrow();
  expect(parse(matrix).concurrency).toEqual({
    group:
      "compat-matrix-${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
    "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
  });
  for (const field of [
    "pull_request:",
    "merge_group:",
    "branches: [main]",
    "pnpm contract:pack",
    "fetch-depth: 0",
    "packages/contracts/src/negotiate.test.ts",
    "outputs.scope != 'minimal'",
  ]) {
    expect(() =>
      check(
        ci.replaceAll(field, field.includes(":") && !field.startsWith("pnpm") ? "other:" : "other"),
      ),
    ).toThrow(/FF-11|YAML/);
  }
  for (const field of [
    "apps/gateway/**",
    "scripts/fetch-motion-ci.sh",
    "old-motion-new-shell",
    "projects@2",
  ]) {
    expect(() => check(ci, matrix.replace(field, "other"))).toThrow(/FF-11/);
  }
  for (const commit of ["main", "a".repeat(39), "0".repeat(40)]) {
    expect(() =>
      checkCompatibility(parse(ci), parse(matrix), pins, { ...current, commit }),
    ).toThrow(/pins/);
  }
});

it("selects the event base and falls back to full scope when uncertain", () => {
  const dir = mkdtempSync(join(tmpdir(), "compat-scope-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const save = (name: string) => {
    writeFileSync(join(dir, name), name);
    git("add", name);
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", name);
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q");
    const base = save("first");
    const script = resolve("scripts/compat-scope.sh");
    const scope = (event: string, payload: unknown) => {
      const path = join(dir, "event");
      const out = join(dir, "out");
      writeFileSync(path, JSON.stringify(payload));
      writeFileSync(out, "");
      execFileSync("bash", [script], {
        cwd: dir,
        env: {
          GITHUB_EVENT_NAME: event,
          GITHUB_SHA: git("rev-parse", "HEAD"),
          GITHUB_EVENT_PATH: path,
          GITHUB_OUTPUT: out,
          GITHUB_STEP_SUMMARY: join(dir, "summary"),
        },
      });
      return read(out).trim();
    };
    const head = save("README.md");
    expect(scope("pull_request", { pull_request: { base: { sha: base } } })).toBe("scope=minimal");
    expect(scope("merge_group", { merge_group: { base_sha: base } })).toBe("scope=minimal");
    expect(scope("push", { before: base })).toBe("scope=minimal");
    for (const before of ["", head, "0".repeat(40), "d".repeat(40)])
      expect(scope("push", { before })).toBe("scope=full");
    save("unknown");
    expect(scope("push", { before: base })).toBe("scope=full");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
