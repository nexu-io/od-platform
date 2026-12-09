import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDirectory } from "./temp-directory.ts";

const script = resolve("scripts/read-http-shadow-inputs.sh");
const spec = "scripts/fixtures/http-contract/openapi.v1.json";

function repository(root: string) {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  git("init", "-b", "main");
  git("commit", "--allow-empty", "-m", "initial fixture");
  const missing = git("rev-parse", "HEAD");
  const snapshot = (text: string) => {
    const file = join(root, spec);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    git("add", spec);
    git("commit", "-m", "fixture snapshot");
    return git("rev-parse", "HEAD");
  };
  const read = (base: string, head: string, event: string, directory: string) =>
    execFileSync("bash", [script, base, head, event, directory], { cwd: root, stdio: "pipe" });
  return { git, missing, snapshot, read };
}

describe("exact HTTP shadow input extraction", () => {
  it("keeps the separate workflow advisory and read-only", () => {
    const workflow = readFileSync(".github/workflows/http-contract-shadow.yml", "utf8");
    expect(workflow).toContain("contents: read");
    expect(workflow).toContain("continue-on-error: true");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).not.toContain("pull_request_target");
    expect(workflow).not.toMatch(/:\s*(?:write|write-all)\b|secrets\.|environment:/);
    expect(workflow).toContain("if: always()");
    expect(workflow).toContain('kind:"fixture-shadow"');
  });
  it("reads exact push snapshots and refuses stale or mismatched inputs", () => {
    using temporary = tempDirectory("od-shadow-git-");
    const { missing, snapshot, read } = repository(temporary.path);
    const base = snapshot("old\n");
    const head = snapshot("new\n");
    const out = join(temporary.path, "report");
    read(base, head, "push", out);
    expect(readFileSync(join(out, "base.json"), "utf8")).toBe("old\n");
    expect(readFileSync(join(out, "head.json"), "utf8")).toBe("new\n");
    expect(() => read(base, head, "push", out)).toThrow("Command failed");
    expect(() => read(head, base, "push", join(temporary.path, "wrong"))).toThrow("Command failed");
    for (const [before, after] of [
      ["main", head],
      [base, "HEAD"],
      [base.slice(0, 12), head],
    ]) {
      expect(() => read(before!, after!, "push", join(temporary.path, "mutable"))).toThrow(
        "Expected exact base and head Git commits",
      );
    }
    const noBase = join(temporary.path, "missing");
    read(missing, head, "push", noBase);
    expect(existsSync(join(noBase, "base.json"))).toBe(false);
    expect(readFileSync(join(noBase, "head.json"), "utf8")).toBe("new\n");
  });
  it("refuses a Git symlink instead of a regular spec", () => {
    using temporary = tempDirectory("od-shadow-link-");
    const { git, snapshot, read } = repository(temporary.path);
    const base = snapshot("old\n");
    const path = join(temporary.path, spec);
    rmSync(path);
    symlinkSync("other.json", path);
    git("add", spec);
    git("commit", "-m", "linked snapshot");
    expect(() =>
      read(base, git("rev-parse", "HEAD"), "push", join(temporary.path, "report")),
    ).toThrow("Expected a regular Git snapshot");
  });
  it("binds pull request snapshots to the exact merge parents", () => {
    using temporary = tempDirectory("od-shadow-pr-");
    const { git, snapshot, read } = repository(temporary.path);
    const base = snapshot("base\n");
    git("switch", "-c", "feature");
    const head = snapshot("head\n");
    git("switch", "main");
    git("merge", "--no-ff", "feature", "-m", "fixture merge");
    const out = join(temporary.path, "report");
    read(base, head, "pull_request", out);
    expect(readFileSync(join(out, "base.json"), "utf8")).toBe("base\n");
    expect(readFileSync(join(out, "head.json"), "utf8")).toBe("head\n");
    expect(() => read(head, base, "pull_request", join(temporary.path, "wrong"))).toThrow(
      "Command failed",
    );
  });
});
