import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkWorkflows } from "../check-workflow-permissions.ts";

const read = (file: string) => readFileSync(".github/workflows/" + file, "utf8");
const source = "56f2455798f01f40381ea32d720c972c00a319b1";
const tree = "b2b1f6287666c30ec5758bc246def41ec30f934b";
const builder = "a".repeat(40);
const name = "feat/design-gateway";
const approval = {
  state: "APPROVED",
  databaseId: 6420895625,
  author: { login: "open-design-crew" },
  commit: { oid: source },
};
const reviews = { nodes: [approval], pageInfo: { hasNextPage: false } };
const parents = { totalCount: 1, nodes: [{ oid: source, tree: { oid: tree } }] };
const pr = {
  state: "OPEN",
  isDraft: false,
  baseRefName: "feat/design-release",
  headRef: { name, target: { oid: builder, parents } },
  headRepository: { nameWithOwner: "nexu-io/od-platform" },
  reviewDecision: "APPROVED",
  latestOpinionatedReviews: reviews,
};
function run(command: string, patch = {}, env = {}) {
  const data = { repository: { pullRequest: { ...pr, ...patch } } };
  return spawnSync(
    "bash",
    ["-ec", 'gh() { echo "$FIXTURE"; }; source scripts/lib/design-gateway.sh; ' + command],
    {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        FIXTURE: JSON.stringify({ data }),
        SOURCE: source,
        GITHUB_SHA: builder,
        GITHUB_REF: "refs/heads/" + name,
        BUILDER: builder,
        ...env,
      },
    },
  );
}

it("requires the pinned builder directly above the Odcrew-approved source and tree", () => {
  expect(run("design_review").status).toBe(0);
  for (const patch of [
    { state: "CLOSED" },
    { isDraft: true },
    { reviewDecision: "CHANGES_REQUESTED" },
    { headRepository: { nameWithOwner: "fork/od-platform" } },
    { headRef: { name, target: { oid: source, parents } } },
    ...[{ totalCount: 2 }, { nodes: [{ oid: source, tree: { oid: builder } }] }, { nodes: [] }].map(
      (change) => ({
        headRef: { name, target: { oid: builder, parents: { ...parents, ...change } } },
      }),
    ),
    ...[
      { pageInfo: { hasNextPage: true } },
      { nodes: [] },
      { nodes: [approval, { state: "CHANGES_REQUESTED" }] },
      ...[
        { state: "DISMISSED" },
        { databaseId: 42 },
        { commit: { oid: builder } },
        { author: { login: "other" } },
      ].map((change) => ({ nodes: [{ ...approval, ...change }] })),
    ].map((change) => ({ latestOpinionatedReviews: { ...reviews, ...change } })),
  ])
    expect(run("design_review", patch).status).not.toBe(0);
  for (const env of [{ SOURCE: builder }, { BUILDER: source }, { GITHUB_REF: "refs/heads/main" }])
    expect(run("design_review", {}, env).status).not.toBe(0);
});

it("binds the fixed Test receipt to the source, signed shell, builder, run and digest", () => {
  const hash = "f".repeat(64);
  const digest = "sha256:" + "d".repeat(64);
  const result = run("design_review && design_receipt " + digest + " " + hash + " 42.1");
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    scope: "test-only",
    appId: "app_3c25fc36b31149c5a31a993e0ab9ba64",
    host: "apps-test.powerformer.net",
    sourceRef: "refs/heads/" + name,
    sourceSha: source,
    builder,
    digest,
    run: "42.1",
    shellSha256: hash,
    tag: "test-only-feat-design-gateway-" + source,
    prefix: "fixed-design-shell/test/" + source + "/",
  });
  expect(run("design_receipt bad " + hash + " 42.1").status).not.toBe(0);
  expect(run("design_receipt " + digest + " bad 42.1").status).not.toBe(0);
});

it("separates Motion composition, Test signing and archival from Orbit and main", () => {
  const caller = "site-merge-gateway.yml";
  const writer = "archive-design-gateway.yml";
  const text = read(caller);
  const archive = read(writer);
  const check = (first: string, second: string) =>
    checkWorkflows(
      new Map([
        [caller, first],
        [writer, second],
      ]),
    );
  expect(check(text, archive)).toEqual([]);
  for (const flow of [text, archive])
    expect(flow).not.toMatch(
      /secrets\.|orbit-test|refs\/heads\/main|set-pointer|OD_PROD_REMOTE_HOST/,
    );
  expect(text).toContain("OD_MOTION_TARBALL=.compose/motion.tgz");
  expect(text).toContain('test "$REGISTER" = false');
  expect(text).toContain('tag="$IMAGE:test-only-feat-design-gateway-$SOURCE"');
  expect(text.match(/design_review/g)).toHaveLength(2);
  expect(archive).toContain('test-only.json shell.tar "oci://');
  expect(archive).toContain('--source-ref "$GITHUB_REF" --source-digest "$BUILDER"');
  expect(archive.indexOf("gh attestation verify")).toBeLessThan(archive.indexOf("role-to-assume:"));
  expect(archive).toContain(
    'archive-gateway-assets.ts "$RUNNER_TEMP/gateway" "$DIGEST" --fixed-design',
  );
  expect(check(text.replace("workflow_dispatch:", "push:"), archive)).not.toEqual([]);
  expect(check(text.replace("contents: read", "packages: write"), archive)).not.toEqual([]);
  expect(check(text, archive.replace("feat/design-gateway", "main"))).not.toEqual([]);
});
