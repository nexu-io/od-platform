import { spawnSync, execFile } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { orbitRequestServer } from "../lib/orbit-request-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { checkWorkflows } from "../check-workflow-permissions.ts";

const name = "site-merge-gateway.yml";
const designBranch = "feat/design-gateway";
const designRef = "refs/heads/" + designBranch;
const workflowRef = "nexu-io/od-platform/.github/workflows/" + name + "@" + designRef;
const source = "c".repeat(40);
const branch = "feat/site-merge-1222";
const path =
  join(import.meta.dirname, "../fixtures/site-merge") +
  ":" +
  dirname(process.execPath) +
  ":/usr/bin:/bin";
const review = { state: "APPROVED", commit: { oid: source } };
const reviews = (nodes: unknown[], hasNextPage = false) => ({ nodes, pageInfo: { hasNextPage } });
const pr = {
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  reviewDecision: "APPROVED",
  headRepository: { nameWithOwner: "nexu-io/od-platform" },
  headRef: { name: branch, target: { oid: source } },
  latestOpinionatedReviews: reviews([review]),
};
function resolve(nodes: unknown[], sha = source, requested = "") {
  return spawnSync(
    "bash",
    [
      "-ec",
      'source scripts/lib/site-merge-gateway.sh; site_merge_ref "$SOURCE" "$REQUESTED_BRANCH"',
    ],
    {
      encoding: "utf8",
      env: {
        PATH: path,
        SOURCE: sha,
        REQUESTED_BRANCH: requested,
        FIXTURE_PULLS: JSON.stringify({
          data: {
            repository: { object: { associatedPullRequests: { totalCount: nodes.length, nodes } } },
          },
        }),
      },
    },
  );
}

it("admits only a unique reviewed same-repo integration tip", () => {
  expect(resolve([pr]).stdout.trim()).toBe("refs/heads/" + branch);
  for (const sha of [source.slice(1), source + "0", source.toUpperCase(), source + "\n"])
    expect(resolve([pr], sha).status).not.toBe(0);
  for (const change of [
    { state: "CLOSED" },
    { isDraft: true },
    { reviewDecision: "REVIEW_REQUIRED" },
    { reviewDecision: "CHANGES_REQUESTED" },
    {
      reviewDecision: null,
      latestOpinionatedReviews: reviews([review, { ...review, state: "CHANGES_REQUESTED" }]),
    },
    { latestOpinionatedReviews: reviews([]) },
    { latestOpinionatedReviews: reviews([{ ...review, commit: { oid: "a".repeat(40) } }]) },
    { headRepository: { nameWithOwner: "fork/od-platform" } },
    { headRef: { ...pr.headRef, target: { oid: "a".repeat(40) } } },
    ...["main", "feat/site-merge-", "feat/site-merge-x/other", "feat/site-merge-x\n"].map(
      (ref) => ({ headRef: { ...pr.headRef, name: ref } }),
    ),
  ])
    expect(resolve([{ ...pr, ...change }]).status).not.toBe(0);
  expect(resolve([pr, pr]).status).not.toBe(0);
  expect(resolve([]).status).not.toBe(0);
});

it.each(["REVIEW_REQUIRED", "CHANGES_REQUESTED", null])(
  "rejects an approved tip with another open PR awaiting or missing approval (%s)",
  (reviewDecision) => {
    const other = {
      ...pr,
      baseRefName: "release",
      reviewDecision,
      latestOpinionatedReviews: reviews([]),
    };
    expect(resolve([pr, other]).status).not.toBe(0);
    expect(resolve([other, pr], source, branch).status).not.toBe(0);
    expect(resolve([pr, { ...other, isDraft: true }]).status).toBe(0);
    expect(resolve([pr, { ...other, state: "CLOSED" }]).status).toBe(0);
  },
);

it.each([null, "APPROVED"])(
  "requires a complete writer review page with decision %s",
  (reviewDecision) => {
    const writers = [
      ...Array.from({ length: 100 }, () => review),
      { state: "CHANGES_REQUESTED", commit: { oid: source } },
    ];
    const first = writers.slice(0, 100);
    const check = (latestOpinionatedReviews: unknown) =>
      resolve([{ ...pr, reviewDecision, latestOpinionatedReviews }]).status;
    expect(check(reviews(first))).toBe(0);
    expect(check(reviews(first, writers.length > first.length))).not.toBe(0);
    expect(check({ nodes: first })).not.toBe(0);
  },
);

it("pins an explicit branch for stacked and other reviewed PRs", () => {
  for (const ref of ["feat/site-merge-shell", "integration/next/shell"]) {
    const stacked = {
      ...pr,
      baseRefName: branch,
      reviewDecision: null,
      headRef: { ...pr.headRef, name: ref },
    };
    expect(resolve([pr, stacked], source, ref).stdout.trim()).toBe("refs/heads/" + ref);
    expect(resolve([pr], source, ref).status).not.toBe(0);
    expect(resolve([stacked], "d".repeat(40), ref).status).not.toBe(0);
    expect(
      resolve([{ ...stacked, latestOpinionatedReviews: reviews([]) }], source, ref).status,
    ).not.toBe(0);
  }
  for (const ref of ["main", "a..b", "foo\nbar", "refs/heads/main"]) {
    expect(
      resolve([{ ...pr, headRef: { ...pr.headRef, name: ref } }], source, ref).status,
    ).not.toBe(0);
  }
});

it("checks both exact refs without credentials or checkout before the build", () => {
  const { jobs } = parse(readFileSync(".github/workflows/" + name, "utf8"));
  expect(jobs.build.needs).toBe("admit");
  expect(jobs.admit.permissions).toEqual({});
  expect(jobs.admit.steps).toHaveLength(1);
  expect(jobs.admit.steps[0].uses).toBeUndefined();
  expect(jobs.admit.environment).toBeUndefined();
  const admit = (ref: string, workflow: string, register = "false", builder = source) =>
    spawnSync("bash", ["-c", jobs.admit.steps[0].run], {
      env: {
        BRANCH: designBranch,
        GITHUB_REF: ref,
        GITHUB_WORKFLOW_REF: workflow,
        GITHUB_SHA: source,
        BUILDER: builder,
        REGISTER: register,
      },
    }).status;
  expect(admit(designRef, workflowRef)).toBe(0);
  expect(admit(designRef, workflowRef, "true")).not.toBe(0);
  expect(admit(designRef, workflowRef, "false", "a".repeat(40))).not.toBe(0);
  for (const variant of ["main", "feat/Design-gateway", "FEAT/DESIGN-GATEWAY"]) {
    const ref = "refs/heads/" + variant;
    const workflow = workflowRef.replace(designRef, ref);
    expect(admit(ref, workflow)).not.toBe(0);
    expect(admit(ref, workflowRef)).not.toBe(0);
    expect(admit(designRef, workflow)).not.toBe(0);
  }
  expect(admit(designRef, workflowRef.replace("site-merge", "Site-merge"))).not.toBe(0);
});

it("loads and saves the tagged image without a Docker file exporter", () => {
  const { jobs } = parse(readFileSync(".github/workflows/" + name, "utf8"));
  const build = jobs.build.steps.find((step: { id?: string }) => step.id === "build").run;
  expect(build).not.toContain("type=docker,dest=");
  expect(build).toContain('--load --tag "test-only:$SOURCE" .');
  expect(build).toContain('docker save "test-only:$SOURCE" -o "$RUNNER_TEMP/runtime.tar"');
  expect(build).toContain('sha256sum "$RUNNER_TEMP/runtime.tar"');
});

it("isolates the branch build from both signing and Orbit credentials", () => {
  const text = readFileSync(".github/workflows/" + name, "utf8");
  const { on, jobs } = parse(text);
  expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
  expect(on.workflow_dispatch.inputs.source).toMatchObject({ required: true, type: "string" });
  expect(on.workflow_dispatch.inputs.branch).toMatchObject({ type: "string", required: true });
  expect(on.workflow_dispatch.inputs.register_orbit.default).toBe(false);
  expect(jobs.build.permissions).toEqual({ contents: "read", "pull-requests": "read" });
  expect(jobs.publish.needs).toBe("build");
  expect(jobs.build.needs).toBe("admit");
  expect(text).toContain('test "$(git rev-parse HEAD)" = "$SOURCE"');
  expect(text).toContain("ai.opendesign.scope=test-only");
  expect(text).toContain("ai.opendesign.source-ref=$GITHUB_REF");
  expect(text).toContain('design_receipts "$digest" "$build"');
  expect(jobs.register).toBeUndefined();
  expect(jobs.archive.needs).toBe("publish");
  expect(JSON.stringify(jobs.build)).not.toMatch(/secrets\.|ORBIT_/);
  expect(JSON.stringify(jobs.publish)).not.toMatch(/secrets\.|docker run|docker build/);
  expect(text.match(/actions\/attest-build-provenance@/g)).toHaveLength(2);
  expect(text).toContain("subject-digest: ${{ steps.push.outputs.digest }}");
  expect(text).toContain("${{ runner.temp }}/test-only.json");
  expect(text).not.toContain("register-site-merge-gateway.sh");
  expect(text).not.toMatch(/publish-fixed|aws-actions|kubectl|deployments/);
  const archive = "archive-design-gateway.yml";
  const check = (value: string) =>
    checkWorkflows(
      new Map([
        [name, value],
        [archive, readFileSync(".github/workflows/" + archive, "utf8")],
      ]),
    );
  expect(check(text)).toEqual([]);
  for (const mutation of [
    text.replace("workflow_dispatch:", "push:"),
    text.replaceAll(designRef, "refs/heads/test"),
    text.replace("contents: read", "packages: write"),
    text.replace("pull-requests: read", "pull-requests: write"),
  ])
    expect(check(mutation)).not.toEqual([]);
});

it("registers both signed subjects only for the dedicated Test app", async () => {
  using dir = tempDirectory("site-merge-registration-");
  const requests: unknown[] = [];
  await using server = orbitRequestServer(requests, () => ({
    status: 201,
    body: { id: "rel_site" },
  }));
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback listener");
  const appId = "app_c9df48f012a94294ae96abc09badf1c5";
  const digest = "sha256:" + "a".repeat(64);
  const sourceRef = "refs/heads/feat/site-merge-shell";
  const main = "b".repeat(40);
  const mainRef = "refs/heads/main";
  const mainWorkflow = workflowRef.replace(designRef, mainRef);
  const env = {
    PATH: path,
    RUNNER_TEMP: dir.path,
    GITHUB_REF: mainRef,
    GITHUB_WORKFLOW_REF: mainWorkflow,
    GITHUB_SHA: main,
    GITHUB_RUN_ID: "42",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "nexu-io/od-platform",
    GITHUB_STEP_SUMMARY: join(dir.path, "summary"),
    ORBIT_APP_ID: appId,
    ORBIT_BUILD_TOKEN: "fixture",
    ORBIT_RELEASE_URL: "http://127.0.0.1:" + address.port + "/releases",
    ORBIT_RELEASE_SOURCE_REF: sourceRef,
    ORBIT_RELEASE_SOURCE_SHA: source,
    DIGEST: digest,
    FIXTURE_SIGNER: "site-merge-gateway",
    FIXTURE_SOURCE: main,
  };
  const run = (patch: Record<string, string>) =>
    promisify(execFile)("bash", ["scripts/register-site-merge-gateway.sh"], {
      env: { ...env, ...patch },
    });
  for (const denial of [
    { ORBIT_APP_ID: "production-app" },
    { ORBIT_APP_ID: "fixed-app" },
    { ORBIT_APP_ID: "ogsd" },
    { ORBIT_RELEASE_SOURCE_REF: "refs/heads/main" },
    { GITHUB_REF: sourceRef },
    { GITHUB_WORKFLOW_REF: mainWorkflow.replace(mainRef, "refs/heads/Main") },
    { FIXTURE_RECEIPT: "invalid" },
    { FIXTURE_IMAGE: "invalid" },
    { FIXTURE_SOURCE: source },
    { FIXTURE_SIGNER: "production-gateway" },
  ])
    await expect(run(denial)).rejects.toThrow(/receipt|main|provenance/);
  expect(requests).toHaveLength(0);
  await run({});
  expect(requests).toMatchObject([
    {
      key: "nexu-io/od-platform:42.2:test-only",
      body: {
        appId,
        sourceRef,
        sourceSha: source,
        buildId: "nexu-io/od-platform:42.2:test-only",
        artifact: {
          kind: "container",
          uri: "ghcr.io/nexu-io/od-platform-gateway@" + digest,
          digest,
        },
      },
    },
  ]);
  expect(JSON.parse(readFileSync(join(dir.path, "verified.json"), "utf8"))).toEqual({
    scope: "test-only",
    sourceRef,
    sourceSha: source,
    digest,
    appId,
    host: "opengame-gw-sm.open-design.powerformer.net",
    tag: "test-only-feat-site-merge-shell-" + source,
  });
});
