// Rules for the GitHub configuration that review would otherwise have to remember: the merge
// queue runs CI, only a pull request's own runs cancel each other, every action is pinned to a
// commit, and Dependabot keeps those pins current. Read as text: the files are small and the
// rules are about single lines.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = ".github/workflows";
const workflows = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name));
const ci = readFileSync(join(WORKFLOWS, "ci.yml"), "utf8");

/** The reusable workflow that runs the gates follows od-harness's major tag on purpose. */
const TAGGED_WORKFLOWS = new Set(["nexu-io/od-harness/.github/workflows/gates.yml@v2"]);

describe("ci.yml", () => {
  it("runs for pull requests, pushes to main and the merge queue", () => {
    const on = /^on:\n((?:[ ]+.*\n|\n)*)/m.exec(ci)?.[1] ?? "";
    expect(on).toMatch(/^ {2}pull_request:/m);
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]/m);
    expect(on).toMatch(/^ {2}merge_group:/m);
  });

  it("cancels superseded runs of a pull request only, never a run on main or in the queue", () => {
    const concurrency = /^concurrency:\n((?: {2}.*\n)*)/m.exec(ci)?.[1] ?? "";
    expect(concurrency).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });
});

describe.each(workflows)("%s", (name) => {
  const text = readFileSync(join(WORKFLOWS, name), "utf8");
  const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)].map((match) => ({
    ref: match[1] ?? "",
    comment: (match[2] ?? "").trim(),
  }));

  it("pins every action to a full commit SHA, with the version in a comment", () => {
    const loose = uses.filter(
      ({ ref, comment }) =>
        !ref.startsWith("./") &&
        !TAGGED_WORKFLOWS.has(ref) &&
        !(/@[0-9a-f]{40}$/.test(ref) && /^# v\d/.test(comment)),
    );
    expect(loose).toEqual([]);
  });
});

describe(".github/dependabot.yml", () => {
  it("keeps the pinned actions current, and only those", () => {
    expect(existsSync(".github/dependabot.yml")).toBe(true);
    const text = readFileSync(".github/dependabot.yml", "utf8");
    expect(text).toMatch(/^version: 2$/m);
    expect([...text.matchAll(/package-ecosystem:\s*(\S+)/g)].map((match) => match[1])).toEqual([
      "github-actions",
    ]);
  });
});
