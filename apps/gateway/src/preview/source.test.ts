import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { githubPreviewSource } from "./source.ts";
import type { Receipt } from "./model.ts";

const repo = "owner/product";
const selection = { repo, pr: 42, sha: "a".repeat(40) };
const receipt: Receipt = {
  ...selection,
  environment: "test",
  app: "alpha",
  run: 100,
  artifact: 200,
  artifactHash: "1".repeat(64),
  sourceSha: "b".repeat(40),
  host: "od-pr-product-42.powerformer.net",
  accessAudience: "2".repeat(64),
  accessAppId: "00000000-0000-0000-0000-000000000001",
  accessPolicyHash: "4".repeat(64),
  testBaseDigest: "5".repeat(64),
  expiresAt: 99,
  graphHash: "3".repeat(64),
  files: {},
};
const source = { repo, app: "alpha", hostLabel: "product", workflowId: 10 };
const repoMetadata = { full_name: repo };
const pr = {
  number: selection.pr,
  state: "open",
  head: { sha: selection.sha, repo: repoMetadata },
  base: { repo: repoMetadata },
};
const run = {
  id: receipt.run,
  workflow_id: source.workflowId,
  head_sha: receipt.sourceSha,
  head_branch: "main",
  status: "completed",
  conclusion: "success",
  event: "workflow_dispatch",
  head_repository: repoMetadata,
};
const artifact = {
  id: receipt.artifact,
  expired: false,
  digest: `sha256:${receipt.artifactHash}`,
  workflow_run: { id: receipt.run, head_sha: receipt.sourceSha },
};
let root: string;
let tokenPath: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "preview-source-"));
  tokenPath = join(root, "token");
  await writeFile(tokenPath, randomBytes(32).toString("hex"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("requires the exact open same-repository PR head and fails closed on API failure", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const verifier = githubPreviewSource(tokenPath, fetcher);
  for (const [value, expected] of [
    [pr, true],
    [{ ...pr, state: "closed" }, false],
    [{ ...pr, head: { ...pr.head, sha: receipt.sourceSha } }, false],
    [{ ...pr, head: { ...pr.head, repo: { full_name: "fork/product" } } }, false],
  ] as const) {
    fetcher.mockResolvedValueOnce(Response.json(value));
    expect(await verifier.current(selection)).toBe(expected);
  }
  expect(
    fetcher.mock.calls.every(([url]) => url === `https://api.github.com/repos/${repo}/pulls/42`),
  ).toBe(true);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(verifier.current(selection)).rejects.toThrow("Preview source unavailable");
});

it("pins the approved main workflow, successful run and immutable artifact digest", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const verifier = githubPreviewSource(tokenPath, fetcher);
  fetcher.mockResolvedValueOnce(Response.json(run)).mockResolvedValueOnce(Response.json(artifact));
  expect(await verifier.trustedRun(receipt, source)).toBe(true);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    `https://api.github.com/repos/${repo}/actions/runs/100`,
    `https://api.github.com/repos/${repo}/actions/artifacts/200`,
  ]);
  for (const invalid of [
    { ...run, workflow_id: 11 },
    { ...run, head_branch: "feature" },
    { ...run, conclusion: "failure" },
    { ...run, event: "pull_request" },
    { ...run, head_sha: selection.sha },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json(invalid));
    expect(await verifier.trustedRun(receipt, source)).toBe(false);
  }
  for (const invalid of [
    { ...artifact, expired: true },
    { ...artifact, digest: "sha256:invalid" },
    { ...artifact, workflow_run: { ...artifact.workflow_run, id: 101 } },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json(run)).mockResolvedValueOnce(Response.json(invalid));
    expect(await verifier.trustedRun(receipt, source)).toBe(false);
  }
});

it("shares only in-flight PR observations, not a cached positive lifecycle decision", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const verifier = githubPreviewSource(tokenPath, fetcher);
  fetcher.mockResolvedValueOnce(Response.json(pr));
  expect(await Promise.all([verifier.current(selection), verifier.current(selection)])).toEqual([
    true,
    true,
  ]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher.mockResolvedValueOnce(Response.json({ ...pr, state: "closed" }));
  expect(await verifier.current(selection)).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
