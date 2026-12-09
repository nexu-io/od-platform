import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256 } from "./contract-index.ts";
import { tempDirectory } from "./temp-directory.ts";

const root = resolve(import.meta.dirname, "../..");
const workflow = readFileSync(join(root, ".github/workflows/contract-candidate.yml"), "utf8");
const archiveVerifier = join(root, "scripts/verify-candidate-archive.sh");
const commit = "a".repeat(40);
const name = "contract-candidate-fixture";
const payload = "fixture archive bytes";
const digest = sha256(payload);

function simulate(change: object = {}, retrieved = payload) {
  using temporary = tempDirectory("od-candidate-archive-");
  const bin = join(temporary.path, "bin");
  mkdirSync(bin);
  const metadata = {
    id: 9,
    name,
    digest: `sha256:${digest}`,
    expired: false,
    workflow_run: { id: 12, head_sha: commit, repository_id: 3, head_repository_id: 3 },
    ...change,
  };
  writeFileSync(join(temporary.path, "metadata.json"), JSON.stringify(metadata));
  writeFileSync(join(temporary.path, "payload.zip"), retrieved);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
case "$2" in
  */artifacts/9) cat "$RUNNER_TEMP/metadata.json" ;;
  */artifacts/9/zip) cat "$RUNNER_TEMP/payload.zip" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  return spawnSync(
    "bash",
    [
      "-e",
      "-c",
      'export PATH="$1:$PATH" RUNNER_TEMP="$2" GITHUB_REPOSITORY=example/platform GITHUB_REPOSITORY_ID=3 GITHUB_RUN_ID=12 GITHUB_SHA="$3"; bash "$4" 9 "$5" "$6" "$RUNNER_TEMP/retrieved.zip"',
      "fixture",
      bin,
      temporary.path,
      commit,
      archiveVerifier,
      digest,
      name,
    ],
    { encoding: "utf8" },
  );
}

describe("candidate archive verification", () => {
  it("retrieves the exact archive from its immutable provider ID and digest", () => {
    expect(simulate().status).toBe(0);
  });
  it.each([
    { expired: true },
    { id: 10 },
    { name: "another-attempt" },
    { digest: `sha256:${"b".repeat(64)}` },
    { workflow_run: { id: 13, head_sha: commit, repository_id: 3, head_repository_id: 3 } },
    { workflow_run: { id: 12, head_sha: commit, repository_id: 4, head_repository_id: 3 } },
    { workflow_run: { id: 12, head_sha: "b".repeat(40), repository_id: 3, head_repository_id: 3 } },
    { workflow_run: { id: 12, head_sha: commit, repository_id: 3, head_repository_id: 4 } },
  ])("rejects provider metadata drift %j", (change) => {
    expect(simulate(change).status).not.toBe(0);
  });
  it("rejects different retrieved bytes even when metadata claims the correct digest", () => {
    expect(simulate({}, "drift").status).not.toBe(0);
  });
  it("runs only after a successful main push CI and has no publish or deploy authority", () => {
    expect(workflow).toContain("workflow_run:\n    workflows: [CI]");
    expect(workflow).toContain("github.event.workflow_run.event == 'push'");
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(workflow).toContain(
      "github.event.workflow_run.head_repository.full_name == github.repository",
    );
    expect(workflow).toContain("ref: ${{ github.event.workflow_run.head_sha }}");
    expect(workflow).toContain("git merge-base --is-ancestor");
    expect(workflow).toContain('contract-candidate-source.ts eligible "$SOURCE_SHA"');
    expect(workflow).toContain(
      'contract-candidate-source.ts metadata "$SOURCE_SHA" "$CI_RUN_ID" "$CI_ATTEMPT"',
    );
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("verify-candidate-archive.sh");
    expect(workflow).not.toMatch(
      /(?:permission[s]?:.*write|: write|environment: npm|id-token|npm publish|secrets\.|overwrite: true)/,
    );
  });
});
