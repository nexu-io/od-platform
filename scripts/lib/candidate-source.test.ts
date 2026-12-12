import { describe, expect, it } from "vitest";
import { candidateCiMetadata } from "./candidate-source.ts";

const commit = "a".repeat(40);
const repo = { full_name: "nexu-io/od-platform" };
const time = "2026-12-09T00:00:00Z";
const gate = "harness-gates / harness-gates";
const input = {
  run: {
    id: 12,
    run_attempt: 1,
    check_suite_id: 13,
    repository: repo,
    head_repository: repo,
    event: "push",
    head_branch: "main",
    head_sha: commit,
    path: ".github/workflows/ci.yml",
    status: "completed",
    conclusion: "success",
  },
  jobs: {
    total_count: 2,
    jobs: [gate, "browser-tests"].map((name, index) => ({
      name,
      id: index + 20,
      run_id: 12,
      run_attempt: 1,
      head_sha: commit,
      status: "completed",
      conclusion: "success",
    })),
  },
  checks: [gate, "browser-tests"].map((name, index) => ({
    name,
    id: index + 20,
    head_sha: commit,
    status: "completed",
    conclusion: "success",
    app: { id: 100 },
    check_suite: { id: 13 },
  })),
  rules: [
    {
      type: "required_status_checks",
      ruleset_source_type: "Repository",
      ruleset_source: repo.full_name,
      parameters: {
        required_status_checks: [gate, "browser-tests"].map((context) => ({
          context,
          integration_id: 100,
        })),
      },
    },
  ],
  pulls: [
    {
      number: 1,
      state: "closed",
      merge_commit_sha: commit,
      merged_at: time,
      base: { ref: "main", repo },
    },
  ],
};
const metadata = (api: Record<string, unknown> = input) => candidateCiMetadata(commit, 12, 1, api);

describe("candidate source provenance", () => {
  it.each([2, 3])("blocks unauthorized main CI attempt %i", (attempt) => {
    expect(() =>
      candidateCiMetadata(commit, 12, attempt, {
        ...input,
        run: { ...input.run, run_attempt: attempt },
      }),
    ).toThrow("controller authorization");
  });
  it("binds the exact merged commit's required checks", () => {
    expect(metadata()).toEqual({
      mergedPr: 1,
      mergeAt: time,
      requiredCheckRunIds: [20, 21],
    });
  });
  it.each([
    [{ run: { ...input.run, event: "pull_request" } }, "main CI run"],
    [{ run: { ...input.run, head_sha: "c".repeat(40) } }, "main CI run"],
    [{ run: { ...input.run, conclusion: "failure" } }, "main CI run"],
    [{ run: { ...input.run, id: 14 } }, "main CI run ID"],
    [{ run: { ...input.run, run_attempt: 3 } }, "main CI attempt"],
    [{ jobs: { ...input.jobs, total_count: 3 } }, "pagination"],
    [{ jobs: { total_count: 1, jobs: [input.jobs.jobs[0]] } }, "required check browser-tests"],
    [{ checks: [{ ...input.checks[0], app: { id: 101 } }, input.checks[1]] }, gate],
    [{ checks: [{ ...input.checks[0], check_suite: { id: 14 } }, input.checks[1]] }, gate],
    [{ checks: [{ ...input.checks[0], conclusion: "failure" }, input.checks[1]] }, gate],
    [{ rules: [] }, "Required harness check"],
    [{ rules: [{ ...input.rules[0], ruleset_source: "example/other" }] }, "unexpected source"],
    [{ pulls: [{ ...input.pulls[0], state: "open" }] }, "merged main PR"],
    [
      { pulls: [{ ...input.pulls[0], merged_at: "2026-02-30T00:00:00Z" }] },
      "Invalid receipt timestamp",
    ],
    [
      { pulls: [{ ...input.pulls[0], merged_at: "2026-12-09T00:00:00+00:00" }] },
      "UTC receipt timestamp",
    ],
    [{ pulls: [] }, "merged main PR"],
    [{ pulls: [{ ...input.pulls[0], merge_commit_sha: "c".repeat(40) }] }, "merged main PR"],
  ])("rejects invalid origin evidence %j", (change, diagnostic) => {
    expect(() => metadata({ ...input, ...change })).toThrow(diagnostic);
  });
  it("validates trigger IDs and accepts organization-scoped required rules", () => {
    expect(() => candidateCiMetadata("HEAD", 12, 2, input)).toThrow("full candidate commit SHA");
    expect(() => candidateCiMetadata(commit, 0, 2, input)).toThrow("Invalid provider ID");
    expect(() => candidateCiMetadata(commit, 12, Number.MAX_SAFE_INTEGER + 1, input)).toThrow(
      "Invalid provider ID",
    );
    expect(
      metadata({
        ...input,
        rules: [
          { ...input.rules[0], ruleset_source_type: "Organization", ruleset_source: "nexu-io" },
        ],
      }),
    ).toMatchObject({ requiredCheckRunIds: [20, 21] });
  });
});
