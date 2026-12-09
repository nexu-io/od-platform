import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDirectory } from "./lib/temp-directory.ts";

const script = join(import.meta.dirname, "check-main-publication.sh");
const first = "a".repeat(40);
const intermediate = "b".repeat(40);
const latest = "c".repeat(40);

function gate(source: string, head: string, overrides: Record<string, string> = {}) {
  using dir = tempDirectory("main-publication-");
  const output = join(dir.path, "output");
  const summary = join(dir.path, "summary");
  writeFileSync(
    join(dir.path, "gh"),
    `#!/bin/bash
[[ "$1" == api && "$3" == --jq ]] || exit 11
case "$2" in
  repos/example/platform/git/ref/heads/main)
    [[ "$MAIN_HEAD" != error ]] || exit 12
    jq -n --arg sha "$MAIN_HEAD" --arg ref "$MAIN_REF" --arg type "$MAIN_TYPE" \\
      '{ref:$ref, object:{sha:$sha, type:$type}}' | jq -r "$4"
    ;;
  "repos/example/platform/compare/$GITHUB_SHA...$MAIN_HEAD?per_page=1")
    [[ "$GITHUB_SHA" != "$MAIN_HEAD" && "$COMPARE_STATUS" != error && "$4" == .status ]] || exit 13
    printf '%s\\n' "$COMPARE_STATUS"
    ;;
  *) exit 14 ;;
esac
`,
    { mode: 0o755 },
  );
  const result = spawnSync("bash", [script], {
    env: {
      PATH: `${dir.path}:/usr/bin:/bin`,
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: source,
      GITHUB_REPOSITORY: "example/platform",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      MAIN_HEAD: head,
      MAIN_REF: "refs/heads/main",
      MAIN_TYPE: "commit",
      COMPARE_STATUS: "ahead",
      ...overrides,
    },
    encoding: "utf8",
  });
  return {
    status: result.status,
    output: existsSync(output) ? readFileSync(output, "utf8") : "",
    summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
  };
}

it("admits an active build, skips covered queued work and blocks stale registration", () => {
  expect(gate(first, first).output).toBe("current=true\n");
  const queued = gate(intermediate, latest);
  expect(queued).toEqual({
    status: 0,
    output: "current=false\n",
    summary: `Main publication skipped: ${intermediate} superseded by ${latest}\n`,
  });
  expect(gate(first, latest).output).toBe("current=false\n");
  expect(gate(latest, latest).output).toBe("current=true\n");
  expect(gate(latest, latest).output).toBe("current=true\n");
  expect(gate(intermediate, latest).output).toBe("current=false\n");
});

it.each([
  { source: first, head: "error", env: {} },
  { source: first, head: "", env: {} },
  { source: first, head: "not-a-sha", env: {} },
  { source: "not-a-sha", head: latest, env: {} },
  { source: first, head: latest, env: { GITHUB_REF: "refs/heads/other" } },
  { source: first, head: latest, env: { MAIN_REF: "refs/heads/other" } },
  { source: first, head: latest, env: { MAIN_TYPE: "tag" } },
  { source: latest, head: first, env: { COMPARE_STATUS: "behind" } },
  { source: first, head: latest, env: { COMPARE_STATUS: "diverged" } },
  { source: first, head: latest, env: { COMPARE_STATUS: "error" } },
  { source: first, head: latest, env: { COMPARE_STATUS: "" } },
])("fails closed if a main push cannot be verified: %j", ({ source, head, env }) => {
  const result = gate(source, head, env);
  expect(result.status).not.toBe(0);
  expect(result.output).toBe("");
  expect(result.summary).toBe("");
});

it("does not change manual dispatch behavior or require a main ref lookup", () => {
  expect(
    gate(first, "error", {
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/other",
    }),
  ).toEqual({ status: 0, output: "current=true\n", summary: "" });
});
