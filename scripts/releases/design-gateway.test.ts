import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { host } from "../lib/motion-release-fixture.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import { designReceiptFixture } from "../lib/design-gateway-fixture.ts";
import { digest } from "../../apps/gateway/src/motion-metadata.ts";
import pin from "../../compose/motion-pin.json" with { type: "json" };
import { expect, it } from "vitest";
import { checkWorkflows } from "../check-workflow-permissions.ts";

const read = (file: string) => readFileSync(".github/workflows/" + file, "utf8");
const source = "c2c008bf3afd1cfe26bc81d0f63aaa53638b1a9f";
const tree = "f4981a60562caab05f5adf93dd609acfc95fde0a";
const builder = "a".repeat(40);
const name = "feat/design-gateway";
const approval = {
  state: "APPROVED",
  databaseId: 7000000123,
  author: { login: "open-design-crew" },
  commit: { oid: builder },
};
const reviews = { nodes: [approval], pageInfo: { hasNextPage: false } };
const target = { oid: builder, tree: { oid: "b".repeat(40) } };
const tip = { oid: "c".repeat(40), tree: target.tree };
const base = { oid: "6f7ba427cf797abe86332cbced249f9ad59e31ed" };
const commits = {
  pageInfo: { hasNextPage: false },
  nodes: [{ commit: { oid: source, tree: { oid: tree } } }],
};
const merged = {
  state: "MERGED",
  baseRefName: name,
  headRepository: { nameWithOwner: "nexu-io/od-platform" },
};
const sourcePr = { ...merged, mergeCommit: base, commits };
const mergeCommit = { ...target, parents: { nodes: [base, tip] } };
const sync = { ...merged, headRefOid: tip.oid, mergeCommit };
const pr = {
  state: "OPEN",
  isDraft: false,
  baseRefName: "feat/design-release",
  headRef: { name, target },
  headRepository: { nameWithOwner: "nexu-io/od-platform" },
  reviewDecision: "APPROVED",
  latestOpinionatedReviews: reviews,
};
function run(command: string, patch = {}, env = {}, merge = {}, original = {}) {
  const data = {
    repository: {
      sourcePr: { ...sourcePr, ...original },
      sync: { ...sync, ...merge },
      pullRequest: { ...pr, ...patch },
    },
  };
  return spawnSync(
    "bash",
    ["-ec", 'gh() { echo "$FIXTURE"; }; source scripts/lib/design-gateway.sh; ' + command],
    {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        FIXTURE: JSON.stringify({ data }),
        SOURCE: source,
        REVIEW_ID: String(approval.databaseId),
        GITHUB_SHA: builder,
        GITHUB_REF: "refs/heads/" + name,
        BUILDER: builder,
        ...env,
      },
    },
  );
}

it("requires the pinned source in the merged tree and a fresh Odcrew approval of that builder", () => {
  expect(run("design_review").status).toBe(0);
  for (const patch of [
    { state: "CLOSED" },
    { isDraft: true },
    { reviewDecision: "CHANGES_REQUESTED" },
    { headRepository: { nameWithOwner: "fork/od-platform" } },
    { headRef: { name, target: { ...target, oid: source } } },
    { headRef: { name, target: { ...target, tree: { oid: source } } } },
    ...[
      { pageInfo: { hasNextPage: true } },
      { nodes: [] },
      { nodes: [approval, { state: "CHANGES_REQUESTED" }] },
      ...[
        { state: "DISMISSED" },
        { databaseId: 42 },
        { commit: { oid: source } },
        { author: { login: "other" } },
      ].map((change) => ({ nodes: [{ ...approval, ...change }] })),
    ].map((change) => ({ latestOpinionatedReviews: { ...reviews, ...change } })),
  ])
    expect(run("design_review", patch).status).not.toBe(0);
  for (const merge of [
    { state: "OPEN" },
    { baseRefName: "main" },
    { headRepository: { nameWithOwner: "fork/od-platform" } },
    { headRefOid: builder },
    { mergeCommit: { ...mergeCommit, oid: source } },
    { mergeCommit: { ...mergeCommit, tree: { oid: source } } },
    ...[
      [base],
      [base, tip, tip],
      [tip, base],
      [{ oid: source }, tip],
      [base, { ...tip, tree: { oid: tree } }],
    ].map((nodes) => ({ mergeCommit: { ...mergeCommit, parents: { nodes } } })),
  ])
    expect(run("design_review", {}, {}, merge).status).not.toBe(0);
  for (const original of [
    { state: "OPEN" },
    { baseRefName: "main" },
    { headRepository: { nameWithOwner: "fork/od-platform" } },
    { mergeCommit: { oid: builder } },
    { commits: { ...commits, pageInfo: { hasNextPage: true } } },
    { commits: { ...commits, nodes: [{ commit: tip }] } },
    { commits: { ...commits, nodes: [{ commit: { oid: source, tree: target.tree } }] } },
  ])
    expect(run("design_review", {}, {}, {}, original).status).not.toBe(0);
  for (const env of [
    { REVIEW_ID: "" },
    { REVIEW_ID: "6420895625" },
    { SOURCE: builder },
    { BUILDER: source },
    { GITHUB_REF: "refs/heads/main" },
  ])
    expect(run("design_review", {}, env).status).not.toBe(0);
});

const image = "sha256:" + "d".repeat(64);
const appId = "app_3c25fc36b31149c5a31a993e0ab9ba64";

it("binds both receipts to the actual host, source, shell, builder, run and digest", async () => {
  using dir = tempDirectory("design-shell-");
  const shell = join(dir.path, "shell");
  await host(shell, "19.2.10");
  const receipt = designReceiptFixture(shell, dir.path, image);
  const hostFile = join(shell, ".od-motion-host.json");
  const hostSha256 = fileSha256(hostFile);
  const hostFingerprint = JSON.parse(readFileSync(hostFile, "utf8")).fingerprint;
  expect(readFileSync(receipt, "utf8").trim().split("\n")).toEqual([
    "Design gateway " + image,
    "Platform " + source,
    "Motion " + pin.commit,
    "Host SHA-256 " + hostSha256,
    "Host fingerprint " + hostFingerprint,
  ]);
  expect(JSON.parse(readFileSync(join(dir.path, "test-only.json"), "utf8"))).toEqual({
    scope: "test-only",
    appId,
    host: "apps-test.powerformer.net",
    sourceRef: "refs/heads/" + name,
    sourceSha: source,
    sourceTree: tree,
    reviewId: String(approval.databaseId),
    builder,
    digest: image,
    run: "42.1",
    shellSha256: fileSha256(join(dir.path, "shell.tar")),
    tag: "test-only-feat-design-gateway-" + source,
    prefix: "fixed-design-shell/test/" + source + "/",
    motionSha: pin.commit,
    hostSha256,
    hostFingerprint,
  });
  const check = (...args: string[]) =>
    spawnSync(process.execPath, ["scripts/check-design-shell.ts", shell, ...args]).status;
  expect(check("previous", "restored")).not.toBe(0);
  const asset = "assets/shared-12345678.js";
  writeFileSync(join(shell, asset), "changed");
  expect(check()).not.toBe(0);
  unlinkSync(hostFile);
  expect(check()).not.toBe(0);
});

it("admits only the verified successful Test build and scoped credential before posting", async () => {
  using dir = tempDirectory("design-register-");
  const shell = join(dir.path, "shell");
  await host(shell, "19.2.10");
  const receipt = designReceiptFixture(shell, dir.path, image);
  const payload = join(dir.path, "request.json");
  const command = (file: string, script: string) =>
    writeFileSync(join(dir.path, file), "#!/usr/bin/env bash\nset -euo pipefail\n" + script, {
      mode: 0o700,
    });
  command(
    "gh",
    `if [[ "$1" == attestation ]]; then
    [[ "$3" != "$DENY" ]]
    exec "$VERIFY" "$@"
  elif [[ "$2" == graphql ]]; then
    echo "$REVIEW"
  elif [[ "$2" == */runs/42 ]]; then
    echo "$RUN"
  elif [[ "$2" == */runs/42/jobs* ]]; then
    echo "$JOBS"
  else exit 1; fi`,
  );
  command("orbit", '[[ "$*" == "tokens list" ]] && echo "$TOKENS"');
  command(
    "curl",
    `[[ "$*" == *"Idempotency-Key: nexu-io/od-platform:42.1:test-only"* ]]
    grep -qx "Authorization: Bearer fixture"
    while [[ "$1" != --json ]]; do shift; done
    [[ "$3" == https://orbit.powerformer.com/api/automation/v1/releases ]]
    printf '%s' "$2" > "$PAYLOAD"
    echo '{"id":"rel_fixed"}'`,
  );
  const credential = {
    app_id: appId,
    environment_id: "test",
    token_hash: digest("fixture"),
    revoked_at: null,
    expires_at: new Date(Date.now() + 60000).toISOString(),
    scopes_json: '["build"]',
  };
  const jobs = [
    { name: "publish", run_attempt: 1, conclusion: "success" },
    {
      name: "archive / archive",
      conclusion: "success",
      steps: [
        { name: "Write and read back only the isolated shell archive", conclusion: "success" },
      ],
    },
  ];
  const post = (token = {}, environment = {}) =>
    spawnSync(
      "bash",
      ["scripts/register-design-gateway.sh", builder, "42.1", image, dir.path, "--register"],
      {
        encoding: "utf8",
        input: "fixture\n",
        env: {
          PATH: dir.path + ":/usr/bin:/bin",
          TMPDIR: dir.path,
          PAYLOAD: payload,
          DENY: "",
          FIXTURE_SIGNER: "site-merge-gateway",
          FIXTURE_SOURCE: builder,
          FIXTURE_REF: "refs/heads/" + name,
          VERIFY: resolve("scripts/fixtures/attestation/gh"),
          TOKENS: JSON.stringify({ items: [{ ...credential, ...token }] }),
          OD_DESIGN_TEST_GATEWAY_REVIEW_ID: String(approval.databaseId),
          REVIEW: JSON.stringify({ data: { repository: { sourcePr, sync, pullRequest: pr } } }),
          RUN: JSON.stringify({
            event: "workflow_dispatch",
            head_sha: builder,
            head_branch: name,
            path: ".github/workflows/site-merge-gateway.yml",
            conclusion: "success",
          }),
          JOBS: JSON.stringify({ total_count: 2, jobs }),
          ...environment,
        },
      },
    );
  for (const env of [
    { OD_DESIGN_TEST_GATEWAY_REVIEW_ID: "6420895625" },
    { FIXTURE_SOURCE: source },
    { FIXTURE_REF: "refs/heads/main" },
    { JOBS: "{}" },
    { JOBS: JSON.stringify({ total_count: 2, jobs: [{ ...jobs[0], run_attempt: 2 }, jobs[1]] }) },
    ...[
      receipt,
      join(dir.path, "shell.tar"),
      join(dir.path, "test-only.json"),
      "oci://ghcr.io/nexu-io/od-platform-gateway@" + image,
    ].map((DENY) => ({ DENY })),
  ])
    expect(post({}, env).status).not.toBe(0);
  for (const bad of [
    { app_id: "wrong" },
    { environment_id: "prod" },
    { token_hash: "other" },
    { revoked_at: "past" },
    { scopes_json: '["build","execute"]' },
    { expires_at: "2000-01-01T00:00:00Z" },
  ])
    expect(post(bad).status).not.toBe(0);
  expect(existsSync(payload)).toBe(false);
  const ok = post();
  expect(ok.stderr).toBe("");
  expect(ok.status).toBe(0);
  expect(ok.stdout).toContain("rel_fixed");
  expect(JSON.parse(readFileSync(payload, "utf8"))).toEqual({
    appId,
    sourceRef: "refs/heads/" + name,
    sourceSha: source,
    buildId: "nexu-io/od-platform:42.1:test-only",
    buildUrl: "https://github.com/nexu-io/od-platform/actions/runs/42",
    artifact: {
      kind: "container",
      digest: image,
      uri: "ghcr.io/nexu-io/od-platform-gateway@" + image,
    },
  });
  unlinkSync(payload);
  writeFileSync(receipt, "wrong");
  expect(post().status).not.toBe(0);
  expect(existsSync(payload)).toBe(false);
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
  for (const flow of [text, archive])
    expect(flow).toContain("REVIEW_ID: ${{ vars.OD_DESIGN_TEST_GATEWAY_REVIEW_ID }}");
  expect(text).toContain("git rev-parse 'HEAD^{tree}'");
  expect(text).toContain("OD_MOTION_TARBALL=.compose/motion.tgz");
  expect(text).toContain('test "$REGISTER" = false');
  expect(text).toContain('tag="$IMAGE:test-only-feat-design-gateway-$SOURCE"');
  expect(text.match(/design_review/g)).toHaveLength(2);
  expect(text).toContain("OD_TEST_REMOTE_HOST=1");
  expect(text).toContain("bash ../scripts/smoke-design-gateway.sh");
  expect(text.indexOf("smoke-design-gateway.sh")).toBeLessThan(text.indexOf("docker save"));
  expect(text.match(/runner.temp }}\/image.txt/g)).toHaveLength(2);
  expect(archive).toContain("verify_design_subjects");
  expect(archive.indexOf("verify_design_subjects")).toBeLessThan(
    archive.indexOf("role-to-assume:"),
  );
  expect(archive).toContain(
    'archive-gateway-assets.ts "$RUNNER_TEMP/gateway" "$DIGEST" --fixed-design',
  );
  expect(check(text.replace("workflow_dispatch:", "push:"), archive)).not.toEqual([]);
  expect(check(text.replace("contents: read", "packages: write"), archive)).not.toEqual([]);
  expect(check(text, archive.replace("feat/design-gateway", "main"))).not.toEqual([]);
});
