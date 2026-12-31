import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { documentHost, facade } from "../lib/motion-release-fixture.ts";
import { tempDirectory } from "../lib/temp-directory.ts";

const sha = "a".repeat(40);
const image = "ghcr.io/nexu-io/od-platform-gateway";
const workflow = readFileSync(".github/workflows/production-gateway.yml", "utf8");
const caller = readFileSync(".github/workflows/publish-gateway-image.yml", "utf8");
const script = resolve("scripts/releases/studio-gateway.sh");
const ref = "refs/heads/main";
const workflowRef = "nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@" + ref;

it("isolates Studio from host, Test, composition, bootstrap and registration", () => {
  const { on, jobs } = parse(caller);
  expect(on.workflow_dispatch.inputs.studio_source).toMatchObject({ type: "string", default: "" });
  const studio = jobs["production-studio"];
  expect(studio.needs).toBe("review-studio");
  const review = jobs[studio.needs];
  expect(review.if).toBe(studio.if);
  expect(review.permissions).toEqual({ contents: "read", "pull-requests": "read" });
  expect(review.steps.at(-1).run).toBe(
    'bash scripts/releases/verify-main-approval.sh "$GITHUB_SHA"',
  );
  expect(jobs.release.with.compose_motion).toContain(
    "github.event_name == 'push' || inputs.compose_motion",
  );
  expect(studio.uses).toBe("./.github/workflows/production-gateway.yml");
  expect(studio.secrets).toBeUndefined();
  expect(studio.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(studio.if).toContain("github.ref == 'refs/heads/main'");
  expect(studio.if).toContain("inputs.studio_source == github.sha");
  const reject = jobs["reject-mixed-studio"].if;
  expect(reject).toContain("inputs.studio_source != github.sha");
  for (const mode of Object.keys(on.workflow_dispatch.inputs)) {
    if (mode === "studio_source") continue;
    expect(on.workflow_dispatch.inputs[mode]).toMatchObject({ type: "boolean", default: false });
    expect(studio.if.split(" && ")).toContain("!inputs." + mode);
    expect(reject).toContain("inputs." + mode);
  }
  for (const job of ["production", "release", "ogsd", "archive-bootstrap"])
    expect(jobs[job].if).toContain("!inputs.studio_source");
  expect(jobs["register-bootstrap"].needs).toBe("archive-bootstrap");
  expect(workflow).toContain(
    'tag="$IMAGE:prod-studio-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"',
  );
  expect(workflow).toContain("'studio-receipt' || 'production-receipt'");
  expect(workflow).toContain(
    'record_gateway_build production-gateway "$IMAGE:$variant-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" "$DIGEST"',
  );
  expect(workflow).toContain('docker pull "$IMAGE@$digest"');
  expect(workflow).toContain("value: ${{ jobs.publish.outputs.verified }}");
  expect(workflow).toContain('.Os == "linux" and .Architecture == "amd64"');
});

function invoke(command: string, args: string[], env = {}, cwd = ".") {
  return spawnSync(
    "bash",
    ["--norc", "-euo", "pipefail", "-c", 'source "$0"; ' + command, script, ...args],
    {
      cwd,
      env: {
        PATH: "/usr/bin:/bin",
        GITHUB_SHA: sha,
        STUDIO_SOURCE: sha,
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "2",
        GITHUB_REF: ref,
        GITHUB_WORKFLOW_REF: workflowRef,
        ...env,
      },
      encoding: "utf8",
    },
  );
}

it("requires the approved full main revision and a Studio-capable Dockerfile", () => {
  using temp = tempDirectory("od-studio-args-");
  const args = (env = {}) => invoke("studio_build_arg", [], env, temp.path);
  const file = join(temp.path, "Dockerfile");
  writeFileSync(file, "ARG OD_PROD_REMOTE_HOST=0\n");
  expect(args().status).not.toBe(0);
  writeFileSync(file, "ARG OD_STUDIO_GATEWAY=0\n");
  expect(args().stdout.trim()).toBe("OD_STUDIO_GATEWAY=1");
  for (const source of ["", sha.slice(1), sha.toUpperCase(), "b".repeat(40), sha + "\n"])
    expect(args({ STUDIO_SOURCE: source }).status).not.toBe(0);
  expect(args({ GITHUB_REF: "refs/heads/Main" }).status).not.toBe(0);
  expect(args({ GITHUB_WORKFLOW_REF: "other" }).status).not.toBe(0);
  expect(workflow).toContain("arg=$(studio_build_arg)");
  expect(workflow).toContain('extra=(--build-arg "$arg"');
  expect(workflow).toContain("--platform linux/amd64 --target runtime");
  expect(workflow).toContain(
    '--build-arg OD_PROD_REMOTE_HOST=1 "${extra[@]}" --build-arg "OD_PLATFORM_SOURCE=$GITHUB_SHA"',
  );
  expect(workflow.indexOf('studio_verify_bundle "')).toBeGreaterThan(
    workflow.indexOf("docker buildx"),
  );
  expect(workflow.indexOf('studio_verify_bundle "')).toBeLessThan(workflow.indexOf("docker save"));
});

it("rejects ordinary, Test and runtime-selectable bundles before publication", () => {
  using temp = tempDirectory("od-studio-markers-");
  const file = join(temp.path, "main.mjs");
  const check = (content: string) => {
    writeFileSync(file, content);
    return invoke('studio_verify_bundle "$1"', [file]).status;
  };
  const valid = "sameSiteRouter OD_STUDIO_SAME_SITE_SIGNING_KEY studio-origin.open-design.ai";
  expect(check(valid)).toBe(0);
  for (const content of [
    "",
    valid.replace("sameSiteRouter", ""),
    valid + " sameSiteOrigin",
    valid + " OD_STUDIO_GATEWAY",
  ])
    expect(check(content)).not.toBe(0);
});

it("binds the verified Studio receipt to a dedicated digest-only Orbit handoff", async () => {
  using temp = tempDirectory("od-studio-receipt-");
  await documentHost(temp.path);
  const digest = "sha256:" + "b".repeat(64);
  const tag = image + ":prod-studio-" + sha + "-42-2";
  const receipt = (value = tag, hash = digest) =>
    invoke('studio_receipt "$@"', [temp.path, value, hash]);
  const result = receipt();
  expect(result.status).toBe(0);
  const parsed = JSON.parse(result.stdout);
  expect(parsed).toMatchObject({
    tag,
    digest,
    platform: sha,
    destination: "od-platform-gateway-studio",
  });
  expect(parsed.release).toEqual({
    sourceRef: ref,
    sourceSha: sha,
    buildId: "nexu-io/od-platform:42.2",
    buildUrl: "https://github.com/nexu-io/od-platform/actions/runs/42",
    artifact: { kind: "container", digest, uri: image + "@" + digest },
  });
  for (const invalid of ["prod-host", "sm", "latest"])
    expect(receipt(tag.replace("prod-studio", invalid)).status).not.toBe(0);
  expect(receipt(tag.replace("-42-2", "-42-1")).status).not.toBe(0);
  expect(receipt(tag, "sha256:abcd").status).not.toBe(0);
  for (const env of [{ GITHUB_REF: "refs/heads/Main" }, { GITHUB_WORKFLOW_REF: "other" }])
    expect(invoke('studio_receipt "$@"', [temp.path, tag, digest], env).status).not.toBe(0);
  writeFileSync(join(temp.path, facade["react-router"]), "changed");
  expect(receipt().status).not.toBe(0);
});

it.each([true, false])(
  "checks the pulled image identity before issuing a receipt (match=%s)",
  async (matches) => {
    using temp = tempDirectory("od-studio-pull-");
    const runtime = join(temp.path, "runtime");
    mkdirSync(runtime);
    writeFileSync(join(runtime, "production-host.tar"), "");
    await documentHost(join(temp.path, "shell"));
    const push = parse(workflow).jobs.publish.steps.find(
      (step: { id?: string }) => step.id === "push",
    );
    const digest = "sha256:" + "d".repeat(64);
    const id = "sha256:" + "c".repeat(64);
    const result = invoke(
      `
    gh() { echo "$GITHUB_SHA"; }
    docker() {
      case "$1 $2" in
        "load -i"|"tag $RUNTIME_ID"|"rm container") ;;
        "login ghcr.io") cat >/dev/null ;;
        "push $IMAGE:prod-studio-$GITHUB_SHA-42-2") echo "tag digest: $DIGEST" ;;
        "pull $IMAGE@$DIGEST") touch "$RUNNER_TEMP/pulled" ;;
        "image inspect")
          case "$3" in
            "$LOCAL_IMAGE") echo "$RUNTIME_ID" ;;
            "$RUNTIME_ID") jq -n --arg sha "$GITHUB_SHA" '[{Os:"linux",Architecture:"amd64",Config:{Labels:{"ai.open-design.gateway":"production-studio","org.opencontainers.image.revision":$sha}}}]' ;;
            "$IMAGE@$DIGEST") echo "$PULLED_ID" ;;
            *) return 2 ;;
          esac ;;
        "create $IMAGE@$DIGEST") touch "$RUNNER_TEMP/created"; echo container ;;
        "cp container:/app/shell") ;;
        *) return 2 ;;
      esac
    }
    ` + push.run,
      [],
      {
        IMAGE: image,
        LOCAL_IMAGE: "production-studio:" + sha,
        ARCHIVE_SHA: createHash("sha256").digest("hex"),
        RUNTIME_ID: id,
        PULLED_ID: matches ? id : "sha256:" + "e".repeat(64),
        DIGEST: digest,
        GH_TOKEN: "",
        GITHUB_ACTOR: "fixture",
        GITHUB_OUTPUT: join(temp.path, "output"),
        RUNNER_TEMP: temp.path,
      },
    );
    expect(result.stderr).toBe("");
    expect(existsSync(join(temp.path, "pulled"))).toBe(true);
    expect(result.status).toBe(matches ? 0 : 1);
    expect(existsSync(join(temp.path, "created"))).toBe(matches);
    expect(existsSync(join(temp.path, "receipt.json"))).toBe(matches);
    expect(existsSync(join(temp.path, "output"))).toBe(matches);
  },
);

it("selects independent reviewed Studio and composed releases on main push", () => {
  const { jobs, on } = parse(caller);
  expect(on.push.branches).toEqual(["main"]);
  for (const job of [jobs.release, jobs["review-studio"]]) {
    expect(job.needs).toBeUndefined();
    expect(job.if).toContain("github.ref == 'refs/heads/main' && (github.event_name == 'push' ||");
  }
  const { env, jobs: production } = parse(workflow);
  expect(env.STUDIO_SOURCE).toBe(
    "${{ github.event_name == 'push' && github.sha || github.event.inputs.studio_source }}",
  );
  expect(env.LOCAL_IMAGE).toContain(
    "(github.event_name == 'push' || github.event.inputs.studio_source) && 'production-studio'",
  );
  for (const job of [production.build, production.publish]) {
    expect(job.if).toContain("github.ref == 'refs/heads/main' && (github.event_name == 'push' ||");
    expect(job.if).toContain("github.workflow_ref == '" + workflowRef + "'");
  }
  expect(jobs["reject-mixed-studio"].if).toContain("github.ref != 'refs/heads/main'");
});

it("skips superseded Studio pushes without admitting a stale manual dispatch", () => {
  using temp = tempDirectory("od-studio-stale-");
  const output = join(temp.path, "output");
  const steps = parse(workflow).jobs.publish.steps;
  const i = steps.findIndex((step: { id?: string }) => step.id === "push");
  const run = (event: string) =>
    invoke(
      `gh() { if [[ "$2" == */compare/* ]]; then echo ahead; else echo ${"b".repeat(40)}; fi; }
     export -f gh
     docker() { touch "$RUNNER_TEMP/docker"; return 1; }
    ` + steps[i].run,
      [],
      {
        GITHUB_EVENT_NAME: event,
        GITHUB_REPOSITORY: "nexu-io/od-platform",
        GITHUB_STEP_SUMMARY: join(temp.path, "summary"),
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: temp.path,
      },
    );
  const push = run("push");
  expect(push.status).toBe(0);
  expect(push.stdout).toContain("superseded by");
  expect(run("workflow_dispatch").status).toBe(1);
  expect(existsSync(output)).toBe(false);
  expect(existsSync(join(temp.path, "docker"))).toBe(false);
  for (const step of steps.slice(i + 1)) expect(step.if).toBe("steps.push.outputs.digest != ''");
});

it("requires provenance for the triggering event and original attempt", () => {
  const digest = "sha256:" + "e".repeat(64);
  const check = (event: string, attempt = "2") =>
    invoke(
      'source scripts/lib/verify-build.sh; verify_gateway_build production-gateway "$GITHUB_SHA"',
      [],
      {
        GITHUB_EVENT_NAME: event,
        GITHUB_REPOSITORY_ID: "1482228800",
        GITHUB_REPOSITORY: "nexu-io/od-platform",
        GITHUB_SERVER_URL: "https://github.com",
        DIGEST: digest,
        ORBIT_RELEASE_BUILD_ID: "nexu-io/od-platform:42.2",
        VERIFIED_BUILD:
          "production-gateway:push:" + sha + ":nexu-io/od-platform:42." + attempt + ":" + digest,
      },
    );
  expect(check("push").status).toBe(0);
  expect(check("workflow_dispatch").status).not.toBe(0);
  expect(check("push", "3").status).not.toBe(0);
});

it("gates Studio registration on a credential-free smoke and the environment app ID", () => {
  const { jobs } = parse(caller);
  const smoke = jobs["smoke-studio"];
  expect(smoke.needs).toBe("production-studio");
  expect(smoke.if).toBe("needs.production-studio.outputs.digest != ''");
  expect(smoke.permissions).toEqual({});
  expect(smoke.steps[0].env).toEqual({ DIGEST: "${{ needs.production-studio.outputs.digest }}" });
  expect(smoke.steps[0].run).toContain("docker run -d --network none --cap-drop ALL");
  const job = jobs["register-studio"];
  expect(job.needs).toEqual(["production-studio", "smoke-studio"]);
  expect(job.environment).toEqual({ name: "orbit-test", deployment: false });
  for (const step of job.steps) expect(step.if).toBe("vars.ORBIT_OD_STUDIO_APP_ID != ''");
  const register = job.steps.at(-1);
  expect(register.env).toMatchObject({
    DIGEST: smoke.steps[0].env.DIGEST,
    VERIFIED_BUILD: "${{ needs.production-studio.outputs.verified }}",
    ORBIT_APP_ID: "${{ vars.ORBIT_OD_STUDIO_APP_ID }}",
    ORBIT_IDEMPOTENCY_SCOPE: "${{ vars.ORBIT_OD_STUDIO_APP_ID }}",
    ORBIT_RELEASE_SOURCE_SHA: "${{ github.sha }}",
    ORBIT_RELEASE_BUILD_ID: "${{ needs.production-studio.outputs.build_id }}",
    ORBIT_BUILD_TOKEN: "${{ secrets.ORBIT_OD_STUDIO_BUILD_TOKEN }}",
  });
  expect(register.run).toContain("bash scripts/register-gateway-release.sh studio");
  const missing = invoke(register.run, [], { ORBIT_BUILD_TOKEN: "" });
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("ORBIT_OD_STUDIO_BUILD_TOKEN");
  expect(
    JSON.stringify(job) + readFileSync("scripts/register-gateway-release.sh", "utf8"),
  ).not.toMatch(/publications|\/deploy|autoDeploy/);
});
