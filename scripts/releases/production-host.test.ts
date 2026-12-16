import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import motion from "../../compose/motion-pin.json" with { type: "json" };
import { SHARED_BUILD_FILE } from "../../registry/motion-delivery.ts";
import { checkWorkflows } from "../check-workflow-permissions.ts";
import { fileSha256 } from "../lib/gateway-inventory.ts";
import { documentHost, facade } from "../lib/motion-release-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";

const name = "production-gateway.yml";
const workflow = readFileSync(join(".github/workflows", name), "utf8");
const caller = readFileSync(".github/workflows/publish-gateway-image.yml", "utf8");

it("requires an explicit production-only manual dispatch on main", () => {
  const { on, jobs } = parse(caller) as {
    on: { workflow_dispatch: { inputs: Record<string, unknown> } };
    jobs: Record<string, { if: string; uses?: string }>;
  };
  expect(on.workflow_dispatch.inputs.production_host).toMatchObject({
    type: "boolean",
    default: false,
  });
  const allow = jobs.production!.if;
  expect(jobs.production!.uses).toBe("./.github/workflows/" + name);
  expect(allow).toContain("github.ref == 'refs/heads/main'");
  expect(allow).toContain("github.event_name == 'workflow_dispatch' && inputs.production_host");
  const reject = jobs["reject-mixed-production"]!.if.replace(/\s+/g, " ");
  expect(reject).toContain("github.ref != 'refs/heads/main'");
  for (const mode of Object.keys(on.workflow_dispatch.inputs).filter(
    (input) => input !== "production_host",
  )) {
    expect(allow.split(" && ")).toContain("!inputs." + mode);
    expect(reject).toContain("|| inputs." + mode);
  }
  for (const job of ["release", "ogsd", "archive-bootstrap"])
    expect(jobs[job]!.if).toContain("!inputs.production_host");
});

const check = (text: string) => checkWorkflows(new Map([[name, text]]));

it("grants writes only to the guarded publisher and attests the single production tag", () => {
  expect(check(workflow)).toEqual([]);
  for (const mutated of [
    workflow.replace("workflow_call:", "workflow_dispatch:"),
    workflow.replace("contents: read", "packages: write"),
    workflow.replace("packages: write", "contents: write"),
    workflow.replaceAll("refs/heads/main", "refs/heads/test"),
    workflow.replaceAll("inputs.production_host == 'true'", "inputs.production_host != 'false'"),
  ])
    expect(check(mutated)).not.toEqual([]);
  const jobs = parse(workflow).jobs;
  expect(jobs.build.permissions).toEqual({ contents: "read" });
  expect(jobs.publish.permissions).toEqual({
    contents: "read",
    packages: "write",
    attestations: "write",
    "id-token": "write",
  });
  expect(workflow).toContain("OD_PROD_REMOTE_HOST=1");
  expect(workflow).toContain(
    'tag="$IMAGE:prod-host-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"',
  );
  expect(workflow.match(/docker push .+/g)).toEqual([
    'docker push "$tag" | tee "$RUNNER_TEMP/production-push.log"',
  ]);
  expect(workflow).toContain("actions/attest-build-provenance@");
  expect(workflow).toContain("subject-digest: ${{ steps.push.outputs.digest }}");
  expect(workflow).toContain("production-host-receipt.sh");
  expect(workflow).not.toMatch(
    /latest|ORBIT_|register-gateway|aws-actions|secrets\.|kubectl|helm /,
  );
});
it("binds a host receipt to the image, source, pin and every shared asset", async () => {
  using temp = tempDirectory("od-host-receipt-");
  const hostFingerprint = await documentHost(temp.path);
  const platform = "a".repeat(40);
  const digest = "sha256:" + "b".repeat(64);
  const tag = "ghcr.io/nexu-io/od-platform-gateway:prod-host-" + platform + "-123-2";
  const run = (value: string) =>
    spawnSync(
      "bash",
      ["scripts/releases/production-host-receipt.sh", temp.path, value, digest, platform],
      { encoding: "utf8" },
    );
  const host = join(temp.path, SHARED_BUILD_FILE);
  const receipt = run(tag);
  expect(receipt.status).toBe(0);
  expect(JSON.parse(receipt.stdout)).toEqual({
    schema: 1,
    platform,
    tag,
    digest,
    hostSha256: fileSha256(host),
    hostFingerprint,
    sharedFiles: JSON.parse(readFileSync(host, "utf8")).files,
    motionPin: motion,
    motionBundled: false,
  });
  expect(run(tag.replace("prod-host", "ogsd")).status).not.toBe(0);
  await writeFile(join(temp.path, facade["react-router"]), "modified");
  expect(run(tag).status).not.toBe(0);
});
