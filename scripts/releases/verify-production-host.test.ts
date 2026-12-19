import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { documentHost } from "../lib/motion-release-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";

const repo = "nexu-io/od-platform";
const sha = "c".repeat(40);
const digest = "sha256:" + createHash("sha256").update("manifest").digest("hex");
const caller = ".github/workflows/publish-gateway-image.yml";
const image = "ghcr.io/" + repo + "-gateway";
const repository = { id: 1482228800, full_name: repo };
const build = { head_sha: sha, run_attempt: 2, status: "completed", conclusion: "success" };

async function simulate(fault = "") {
  using temp = tempDirectory("production-host-");
  const file = (name: string) => join(temp.path, name);
  const save = (name: string, data: unknown) => writeFileSync(file(name), JSON.stringify(data));
  const stub = (name: string, body: string) =>
    writeFileSync(file(name), "#!/usr/bin/env bash\nset -euo pipefail\n" + body, { mode: 0o755 });
  await documentHost(file("shell"));
  const tag = image + ":" + (fault === "regular" ? "sha-" + sha : "prod-host-" + sha + "-42-2");
  const receipt = JSON.parse(
    execFileSync(
      "bash",
      [
        "scripts/releases/production-host-receipt.sh",
        file("shell"),
        image + ":prod-host-" + sha + "-42-2",
        digest,
        sha,
      ],
      { encoding: "utf8" },
    ),
  );
  save("receipt.json", { ...receipt, tag, ...(fault === "pin" && { motionPin: {} }) });
  execFileSync("zip", ["-q", "receipt.zip", "receipt.json"], { cwd: temp.path });
  const pull = {
    merged: true,
    baseRefName: "main",
    mergeCommit: { oid: sha },
    headRefOid: sha,
    reviewDecision: null,
    latestOpinionatedReviews: {
      pageInfo: { hasNextPage: false },
      nodes: [{ state: "APPROVED", commit: { oid: fault === "unreviewed" ? "other" : sha } }],
    },
  };
  save("review", {
    data: { repository: { object: { associatedPullRequests: { nodes: [pull] } } } },
  });
  save("run", {
    ...build,
    id: fault === "run" ? 43 : 42,
    repository,
    head_repository: repository,
    head_branch: "main",
    workflow_id: 443137702,
    path: caller,
    event: "workflow_dispatch",
    referenced_workflows: [
      {
        sha,
        ref: "refs/heads/main",
        path: repo + "/.github/workflows/production-gateway.yml@" + sha,
      },
    ],
  });
  save("jobs", {
    total_count: 2,
    jobs: ["build", "publish"].map((name) => ({
      ...build,
      run_id: 42,
      name: (fault === "skipped" ? "release" : "production") + " / " + name,
    })),
  });
  save("artifacts", {
    total_count: 1,
    artifacts: [
      {
        id: 901,
        name: "production-receipt-42-2",
        expired: false,
        digest: fault === "checksum" ? digest : "sha256:" + fileSha256(file("receipt.zip")),
        workflow_run: {
          id: 42,
          head_branch: "main",
          head_sha: sha,
          head_repository_id: repository.id,
          repository_id: repository.id,
        },
      },
    ],
  });
  const predicate = {
    runDetails: {
      metadata: {
        invocationId: `https://github.com/${repo}/actions/runs/42/attempts/${fault === "attempt" ? 1 : 2}`,
      },
    },
    buildDefinition: {
      externalParameters: { workflow: { path: caller } },
      internalParameters: {
        github: { event_name: "workflow_dispatch", repository_id: String(repository.id) },
      },
    },
  };
  save("signed", [{ verificationResult: { statement: { predicate } } }]);
  save("inventory", { schema: 1, products: fault === "bundled" ? { motion: {} } : {} });
  stub(
    "git",
    `
case "$1" in
  merge-base) [[ "$*" == "merge-base --is-ancestor $SOURCE $GITHUB_SHA" ]] ;;
  show) [[ "$2" == "$SOURCE:compose/motion-pin.json" ]]; cat compose/motion-pin.json ;;
  *) exit 1 ;;
esac`,
  );
  stub(
    "gh",
    `
case "$2" in
  graphql) cat "$RUNNER_TEMP/review" ;;
  */runs/42/attempts/2) cat "$RUNNER_TEMP/run" ;;
  */attempts/2/jobs*) cat "$RUNNER_TEMP/jobs" ;;
  */runs/42/artifacts?name=production-receipt-42-2) cat "$RUNNER_TEMP/artifacts" ;;
  */artifacts/901/zip) cat "$RUNNER_TEMP/receipt.zip" ;;
  verify)
    [[ "$3" == "oci://${image}@$DIGEST" && "\${*: -2}" == "--format json" ]]
    bash scripts/fixtures/attestation/gh "\${@:1:$#-2}"
    cat "$RUNNER_TEMP/signed" ;;
  *) exit 1 ;;
esac`,
  );
  stub(
    "docker",
    `
case "$1" in
  buildx) [[ "$4" == "${image}:prod-host-$SOURCE-42-2" ]]; printf '%s' "$MANIFEST" ;;
  pull|create) [[ "$2" == "${image}@$DIGEST" ]]; echo container ;;
  cp)
    case "$2" in
      container:/app/shell) cp -r "$RUNNER_TEMP/shell" "$3" ;;
      container:/app/release-manifest.json) cp "$RUNNER_TEMP/inventory" "$3" ;;
      *) exit 1 ;;
    esac ;;
  rm) exit 0 ;;
  *) exit 1 ;;
esac`,
  );
  const result = spawnSync("bash", ["scripts/releases/verify-production-host.sh"], {
    env: {
      PATH: temp.path + ":/usr/bin:/bin",
      RUNNER_TEMP: temp.path,
      GITHUB_OUTPUT: file("output"),
      GITHUB_STEP_SUMMARY: file("summary"),
      GITHUB_SHA: "a".repeat(40),
      GITHUB_RUN_ID: fault === "self" ? "42" : "91",
      SOURCE: sha,
      DIGEST: digest,
      BUILD_RUN: "42",
      BUILD_ATTEMPT: "2",
      DESTINATION: fault === "destination" ? "app_other" : "app_3c25fc36b31149c5a31a993e0ab9ba64",
      FIXTURE_SIGNER: fault === "signer" ? "gateway-release" : "production-gateway",
      FIXTURE_SOURCE: sha,
      MANIFEST: fault === "digest" ? "wrong" : "manifest",
    },
    encoding: "utf8",
  });
  return {
    ...result,
    output: existsSync(file("output")) ? readFileSync(file("output"), "utf8") : "",
  };
}

it("binds the downloaded receipt and signed invocation to the pulled host", async () => {
  const result = await simulate();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.output).toBe("digest=" + digest + "\n");
});

it.each([
  "signer",
  "regular",
  "digest",
  "run",
  "attempt",
  "destination",
  "self",
  "checksum",
  "pin",
  "skipped",
  "unreviewed",
  "bundled",
])("rejects %s without emitting a digest", async (fault) => {
  const result = await simulate(fault);
  expect(result.status).not.toBe(0);
  expect(result.output).toBe("");
});
