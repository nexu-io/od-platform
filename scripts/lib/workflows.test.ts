// Rules for the GitHub configuration that review would otherwise have to remember: the merge
// queue runs CI, only a pull request's own runs cancel each other, every action is pinned to a
// commit, and Dependabot keeps those pins current. Read as text: the files are small and the
// rules are about single lines.
import { spawnSync } from "node:child_process";
import { tempDirectory } from "./temp-directory.ts";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = ".github/workflows";
const workflows = readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name));
const ci = readFileSync(join(WORKFLOWS, "ci.yml"), "utf8");

describe("ci.yml", () => {
  it("runs for pull requests, pushes to main and the merge queue", () => {
    const on = /^on:\n((?:[ ]+.*\n|\n)*)/m.exec(ci)?.[1] ?? "";
    expect(on).toMatch(/^ {2}pull_request:/m);
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]/m);
    expect(on).toMatch(/^ {2}merge_group:/m);
  });

  it("cancels superseded runs of a pull request only, never a run on main or in the queue", () => {
    const concurrency = /^concurrency:\n((?: {2}.*\n)*)/m.exec(ci)?.[1] ?? "";
    expect(concurrency).toContain(
      "group: ci-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
    );
    expect(ci).toContain("fetch-depth: 0");
    expect(ci).toContain("bash scripts/check-ci-base.sh");
    expect(concurrency).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });
});

describe.each(["release.yml", "release-dev-runtime.yml"])("%s", (workflow) => {
  const release = readFileSync(join(WORKFLOWS, workflow), "utf8");

  it("separates read-only verification, index archive and npm OIDC publication", () => {
    const [, verify, archive, publish] = release.split(/^ {2}(?:verify|archive-index|publish):$/m);
    const permissions = /^ {4}permissions:\n(?: {6}.*\n)+/gm;
    expect(release).toMatch(/^permissions: \{\}$/m);
    expect(verify?.match(permissions)).toEqual(["    permissions:\n      contents: read\n"]);
    expect(archive?.match(permissions)).toEqual(["    permissions:\n      contents: write\n"]);
    expect(publish?.match(permissions)).toHaveLength(1);
    expect(publish?.match(permissions)?.[0]).toMatch(
      /^    permissions:\n      id-token: write(?: #.*)?\n$/,
    );
    expect(publish).toMatch(/^ {4}environment: npm$/m);
    expect(archive).toMatch(/^ {4}needs: verify$/m);
    expect(publish).toMatch(/^ {4}needs: \[verify, archive-index\]$/m);
    expect(archive).toContain("uses: ./.github/workflows/archive-contract-index.yml");
    expect(verify).toContain("node scripts/contract-release.ts manifest");
    expect(verify).toContain("node scripts/contract-release.ts index");
    expect(publish).toContain("sha512-");
    expect(publish).toContain("contract-index.json");
  });
});

it("archives hash-verified release evidence without overwriting existing assets", () => {
  const archive = readFileSync(join(WORKFLOWS, "archive-contract-index.yml"), "utf8");
  expect(archive).toContain("sha256sum --check --strict -");
  expect(archive).toContain("gh release create");
  expect(archive).toContain("gh release download");
  expect(archive).toContain(".isDraft == false");
  expect(archive).toContain("cmp ");
  expect(archive).not.toContain("--clobber");
});

it("queues complete main gateway publications through registration", () => {
  const publish = readFileSync(join(WORKFLOWS, "publish-gateway-image.yml"), "utf8");
  const concurrency = /^concurrency:\n((?: {2}.*\n)*)/m.exec(publish)?.[1] ?? "";
  expect(concurrency).toContain("github.ref == 'refs/heads/main' && 'main' || github.sha");
  expect(concurrency).toMatch(/^ {2}queue: max$/m);
  expect(concurrency).not.toContain("cancel-in-progress:");
});

it("runs only a lightweight freshness check for a superseded push", () => {
  const release = readFileSync(join(WORKFLOWS, "gateway-release.yml"), "utf8");
  const [, publish, archive, smoke] = release.split(/^  (?:publish|archive|smoke|register):$/m);
  const [, gate] = publish?.split("      - name: Admit the current main publication") ?? [];
  const [admission, admitted] = gate?.split("run: bash scripts/check-main-publication.sh") ?? [];
  expect(admission).toContain("id: freshness");
  expect(admission).toContain("timeout-minutes: 2");
  expect(admission).toContain("GH_TOKEN: ${{ github.token }}");
  expect(admitted).toBeDefined();
  const steps = admitted?.split(/^      - /m).slice(1) ?? [];
  expect(steps.length).toBeGreaterThan(0);
  for (const step of steps) {
    expect(step).toContain("if: steps.freshness.outputs.current == 'true'");
  }
  for (const job of [archive, smoke]) {
    expect(job).toContain("if: needs.publish.outputs.digest != ''");
  }
});

it("gates independent gr-a and fixed Test registration on smoke and required asset archive", () => {
  const caller = readFileSync(join(WORKFLOWS, "publish-gateway-image.yml"), "utf8");
  const publish = readFileSync(join(WORKFLOWS, "gateway-release.yml"), "utf8");
  expect(caller).toContain("uses: ./.github/workflows/gateway-release.yml");
  for (const secret of ["ORBIT_OD_GRA_BUILD_TOKEN", "ORBIT_OD_PLATFORM_GATEWAY_BUILD_TOKEN"]) {
    expect(caller).toContain(`${secret}: \${{ secrets.${secret} }}`);
    expect(publish).toContain(`${secret}:\n        required: false`);
  }
  const [, register, fixed] = publish.split(/^  (?:register|register-fixed-test):$/m);
  const condition = register?.split(/^    runs-on:/m)[0];
  expect(caller).toMatch(
    /^ {6}register_orbit:\n {8}description: .+\n {8}type: boolean\n {8}default: false$/m,
  );
  expect(condition).toContain("github.event_name == 'workflow_dispatch'");
  expect(condition).toContain("inputs.register_orbit");
  expect(condition).toContain("vars.OD_ASSET_ARCHIVE_MODE == 'required'");
  expect(condition).toContain("needs.publish.outputs.digest != ''");
  expect(condition).toContain(
    "needs.archive.outputs.archived_digest == needs.publish.outputs.digest",
  );
  expect(register).toMatch(/^    needs: \[publish, smoke, archive\]$/m);
  expect(fixed).toMatch(/^    needs: \[publish, smoke, archive\]$/m);
  expect(fixed).toContain("inputs.register_fixed_test");
  expect(fixed).toContain("vars.OD_ASSET_ARCHIVE_MODE == 'required'");
  expect(fixed).toContain("needs.archive.outputs.archived_digest == needs.publish.outputs.digest");
  expect(fixed).toContain("vars.ORBIT_OD_PLATFORM_GATEWAY_APP_ID");
  expect(fixed).not.toContain("ORBIT_OD_GRA_APP_ID");
  const [, manual, freshness, auto, artifact] =
    fixed?.split(
      /^      - (?:name: (?:Register the gateway image with Orbit|Recheck main before fixed Test publication|Publish the archived image to fixed Test)|uses: actions\/upload-artifact@.*)$/m,
    ) ?? [];
  expect(manual).toContain("if: github.event_name == 'workflow_dispatch'");
  expect(manual).toContain("run: bash scripts/register-gateway-release.sh");
  expect(freshness).toContain("if: github.event_name == 'push'");
  expect(freshness).toContain("id: freshness");
  expect(freshness).toContain("timeout-minutes: 2");
  expect(freshness).toContain("GH_TOKEN: ${{ github.token }}");
  expect(freshness).toContain("run: bash scripts/check-main-publication.sh");
  expect(auto).toContain(
    "if: github.event_name == 'push' && steps.freshness.outputs.current == 'true'",
  );
  expect(artifact).toContain(
    "if: github.event_name == 'push' && steps.freshness.outputs.current == 'true'",
  );
  expect(artifact).toContain(
    "name: fixed-test-publication-${{ github.run_id }}-${{ github.run_attempt }}",
  );
  expect(artifact).toContain("path: ${{ runner.temp }}/fixed-test-publication-evidence.json");
  expect(artifact).toContain("if-no-files-found: error");
  expect(auto).toContain("run: bash scripts/publish-fixed-test-release.sh");
  expect(auto).toContain("ORBIT_APP_ID: ${{ vars.ORBIT_OD_PLATFORM_GATEWAY_APP_ID }}");
  expect(auto).toContain("ORBIT_BUILD_TOKEN: ${{ secrets.ORBIT_OD_PLATFORM_GATEWAY_BUILD_TOKEN }}");
  expect(auto).toContain("ARCHIVED_DIGEST: ${{ needs.archive.outputs.archived_digest }}");
  expect(register).not.toContain("publish-fixed-test-release.sh");
  expect(caller).toContain(
    "github.event_name == 'push' && vars.ORBIT_FIXED_TEST_AUTO_REGISTER == 'true'",
  );
});

it("bootstraps fixed Test with the original verified RC and no rebuild", () => {
  const caller = readFileSync(join(WORKFLOWS, "publish-gateway-image.yml"), "utf8");
  const [, normal, archive, register] = caller.split(
    /^  (?:release|archive-bootstrap|register-bootstrap):$/m,
  );
  const digest = "sha256:e5efb81189caad8a8f94a30bc0b8935e5db4de6c8eaf73ec4a9b0b270d33876c";
  expect(normal).toContain("!inputs.bootstrap_fixed_test");
  expect(archive).toContain("github.ref == 'refs/heads/main'");
  expect(archive).toContain("inputs.bootstrap_fixed_test");
  expect(archive).toContain("vars.OD_ASSET_ARCHIVE_MODE == 'required'");
  expect(archive).toContain("uses: ./.github/workflows/archive-gateway-assets.yml");
  expect(archive).toContain(`digest: ${digest}`);
  expect(register).toContain("needs: archive-bootstrap");
  expect(register).toContain(`needs.archive-bootstrap.outputs.archived_digest == '${digest}'`);
  expect(register).toContain("ORBIT_RELEASE_SOURCE_SHA: 2274dbfe032efbcfb602c6eb1011eed13a6ee287");
  expect(register).toContain("ORBIT_RELEASE_BUILD_ID: nexu-io/od-platform:48018245129.1");
  expect(register).toContain(
    "ORBIT_RELEASE_BUILD_URL: https://github.com/nexu-io/od-platform/actions/runs/48018245129",
  );
  expect(register).toContain(`DIGEST: ${digest}`);
  expect(register).not.toContain("ORBIT_OD_GRA_APP_ID");
  expect(register).not.toContain("publish-fixed-test-release.sh");
});

it("exposes the archived digest only after a successful immutable asset upload", () => {
  const archive = readFileSync(join(WORKFLOWS, "archive-gateway-assets.yml"), "utf8");
  expect(archive).toContain("value: ${{ jobs.archive.outputs.archived_digest }}");
  expect(archive).toContain("archived_digest: ${{ steps.upload.outputs.archived_digest }}");
  const upload = archive.split("      - name: Upload immutable assets\n")[1];
  expect(upload).toContain("id: upload");
  expect(upload).toContain("if: steps.config.outputs.enabled == 'true'");
  expect(upload).toContain(
    'node scripts/archive-gateway-assets.ts "$RUNNER_TEMP/gateway" "$DIGEST"\n          printf',
  );
  expect(upload).toContain("archived_digest=%s");
});

describe.each(workflows)("%s", (name) => {
  const text = readFileSync(join(WORKFLOWS, name), "utf8");
  const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)].map((match) => ({
    ref: match[1] ?? "",
    comment: (match[2] ?? "").trim(),
  }));

  it("pins every action to a full commit SHA, with the version in a comment", () => {
    const loose = uses.filter(
      ({ ref, comment }) =>
        !ref.startsWith("./") && !(/@[0-9a-f]{40}$/.test(ref) && /^# v\d/.test(comment)),
    );
    expect(loose).toEqual([]);
  });
});

describe(".github/dependabot.yml", () => {
  it("keeps the pinned actions current, and only those", () => {
    expect(existsSync(".github/dependabot.yml")).toBe(true);
    const text = readFileSync(".github/dependabot.yml", "utf8");
    expect(text).toMatch(/^version: 2$/m);
    expect([...text.matchAll(/package-ecosystem:\s*(\S+)/g)].map((match) => match[1])).toEqual([
      "github-actions",
    ]);
  });
});

it("writes only immutable Test preview revocation markers from trusted lifecycle events", () => {
  const caller = readFileSync(join(WORKFLOWS, "pr-preview-revoke.yml"), "utf8");
  const writer = readFileSync(join(WORKFLOWS, "revoke-preview-record.yml"), "utf8");
  expect(caller).toContain('cron: "*/5 * * * *"');
  expect(caller).toContain("workflow_dispatch:");
  expect(caller + writer).not.toContain("pull_request_target");
  expect(caller).toContain("name: Revoke frontend PR preview (Test)");
  expect(caller).toContain("vars.OD_PR_PREVIEW_REVOCATION_ENABLED == 'true'");
  expect(caller).toContain("vars.OD_PR_PREVIEW_PILOT_RECEIPTS != ''");
  expect(caller).toContain("permissions: {}");
  expect(caller + writer).not.toContain("environment:");
  expect(caller + writer).not.toContain("contents: write");
  expect(caller).toContain("github.ref == 'refs/heads/main'");
  for (const workflow of [caller, writer]) {
    expect(workflow).toContain("pull-requests: read");
    expect(workflow).toContain("id-token: write");
    expect(workflow).not.toContain("contents:");
  }
  expect(caller).toContain("uses: ./.github/workflows/revoke-preview-record.yml");
  expect(writer).toContain("github.event_name == 'schedule'");
  expect(writer).toContain("github.event_name == 'workflow_dispatch'");
  expect(writer).toContain("github.ref == 'refs/heads/main'");
  expect(writer).toContain('if .state == "closed" then "closed"');
  expect(writer).toContain('elif .head.sha != $sha then "head-changed"');
  expect(writer).toContain("vars.OD_PR_PREVIEW_PILOT_RECEIPTS");
  expect(writer).toContain('key="revocations/od-pr-platform-$pr.powerformer.net/$sha"');
  expect(writer).toContain("--if-none-match '*'");
  expect(writer).toContain("--expected-bucket-owner 186593931982");
  expect(writer).toContain("refly-test-od-pr-preview-revoker");
  expect(caller + writer).not.toContain("actions/checkout");
  expect(writer).not.toContain("s3api delete");
  expect(writer).not.toContain("secrets.");
});

it("restricts remote host builds to manual fixed Test registration", () => {
  const caller = readFileSync(join(WORKFLOWS, "publish-gateway-image.yml"), "utf8");
  const release = readFileSync(join(WORKFLOWS, "gateway-release.yml"), "utf8");
  const docker = readFileSync("Dockerfile", "utf8");
  expect(caller).toMatch(
    /^ {6}test_remote_host:\n {8}description: .+\n {8}type: boolean\n {8}default: false$/m,
  );
  expect(caller).toContain(
    "test_remote_host: ${{ github.event_name == 'workflow_dispatch' && inputs.test_remote_host }}",
  );
  const [, reject] = caller.split(/^  reject-remote-bootstrap:$/m);
  const rejection = reject?.split(/^  release:$/m)[0];
  expect(rejection).toContain("inputs.test_remote_host && inputs.bootstrap_fixed_test");
  expect(rejection).toContain("exit 1");
  expect(caller).toContain("inputs.bootstrap_fixed_test && !inputs.test_remote_host");
  expect(release).toContain(
    '"$GITHUB_EVENT_NAME" == workflow_dispatch && "$GITHUB_REF" == refs/heads/main',
  );
  expect(release).toContain(
    '"$COMPOSE_MOTION" == true && "$REGISTER_FIXED_TEST" == true && "$REGISTER_ORBIT" == false',
  );
  expect(release).toContain("suffix=-test-remote");
  expect(release).toContain("inputs.register_orbit && !inputs.test_remote_host");
  expect(release).toContain('test ! -e "$RUNNER_TEMP/gateway-shell/.od-motion-host.json"');
  expect(release).toContain(
    'node scripts/verify-remote-host.ts "$RUNNER_TEMP/gateway-shell" "$RUNNER_TEMP/gateway-symbols"',
  );
  expect(docker).toContain("ARG OD_TEST_REMOTE_HOST=0");
  expect(docker).toContain("--mode remote --artifact .compose/test-motion-release");
});

it("pins the isolated Design publishing job to the manual caller and protected environment", () => {
  const caller = readFileSync(join(WORKFLOWS, "publish-design-test.yml"), "utf8");
  const publisher = readFileSync(join(WORKFLOWS, "publish-design-test-artifacts.yml"), "utf8");
  const [, build, attest, publish] = caller.split(/^ {2}(?:build|attest-build|publish):$/m);
  expect(caller).toMatch(/^on:\n {2}workflow_dispatch:/m);
  expect(caller).not.toMatch(/^ {2}(?:push|pull_request):/m);
  expect(build).not.toContain("id-token: write");
  expect(build).not.toContain("secrets.");
  expect(publish).toContain("inputs.publish && github.ref == 'refs/heads/main'");
  expect(attest).toContain("needs: build");
  expect(attest).toContain("id-token: write");
  expect(attest).toContain("attestations: write");
  expect(attest).not.toContain("secrets.");
  expect(attest).not.toContain("aws-actions/configure-aws-credentials");
  expect(publish).toContain("needs: [build, attest-build]");
  expect(publish).toContain("uses: ./.github/workflows/publish-design-test-artifacts.yml");
  expect(publish).not.toContain("secrets: inherit");
  expect(publish).toContain(
    "OD_DESIGN_TEST_ORBIT_BUILD_TOKEN: ${{ secrets.OD_DESIGN_TEST_ORBIT_BUILD_TOKEN }}",
  );
  expect(publisher).toMatch(/^on:\n {2}workflow_call:/m);
  expect(publisher).toMatch(
    /^ {4}secrets:\n {6}OD_DESIGN_TEST_ORBIT_BUILD_TOKEN:\n {8}required: false$/m,
  );
  expect(publisher).toContain("github.event_name == 'workflow_dispatch'");
  expect(publisher).toContain(
    "github.workflow_ref == 'nexu-io/od-platform/.github/workflows/publish-design-test.yml@refs/heads/main'",
  );
  expect(publisher).toContain("environment: orbit-test-design");
  expect(publisher).toContain("secrets.OD_DESIGN_TEST_ORBIT_BUILD_TOKEN");
});

it("binds each job with a write grant to the platform repository before it starts", () => {
  const missing: string[] = [];
  for (const file of workflows) {
    const text = readFileSync(join(WORKFLOWS, file), "utf8");
    for (const job of text.split(/^  [\w-]+:$/m)) {
      if (!/^      [\w-]+: write/m.test(job)) continue;
      const condition = job.match(/^    if: .*(?:\n      .*)*/m)?.[0];
      if (
        !condition?.includes("github.repository == 'nexu-io/od-platform'") ||
        (text.includes("  workflow_call:") && !condition.includes("github.workflow_ref"))
      ) {
        missing.push(file);
      }
    }
  }
  expect(missing).toEqual([]);
});

it("signs only freshly rebuilt Game fixtures on a manual platform main dispatch", () => {
  const workflow = readFileSync(join(WORKFLOWS, "build-game-test.yml"), "utf8");
  expect(workflow).toContain("on:\n  workflow_dispatch:\n\npermissions: {}");
  expect(workflow).toContain("github.repository == 'nexu-io/od-platform'");
  expect(workflow).toContain("github.ref == 'refs/heads/main'");
  expect(workflow).toContain(
    "github.workflow_ref == 'nexu-io/od-platform/.github/workflows/build-game-test.yml@refs/heads/main'",
  );
  expect(workflow).not.toMatch(
    /secrets\.|aws-actions|download-artifact|set-pointer|game-test-archive/,
  );
  expect(workflow).toMatch(
    /node scripts\/releases\/game-test-graphs\.ts[^]*actions\/attest-build-provenance@[^]*verify_attestation[^]*actions\/upload-artifact@/,
  );
  for (const label of ["N-1", "N"]) expect(workflow).toContain(`/game-test/${label}/release.json`);
  expect(workflow).toContain('build-game-test "$GITHUB_SHA"');
});

it("isolates the registered product build from Test App signing and deployment", () => {
  const workflow = readFileSync(join(WORKFLOWS, "build-test-app.yml"), "utf8");
  const [build, attest] = workflow.split("\n  attest:\n");
  expect(workflow).not.toMatch(/secrets\.|aws-actions|set-pointer| archive | activate /);
  expect(build).not.toMatch(/: write|actions\/attest-/);
  const admission = readFileSync("scripts/lib/test-app-source.sh", "utf8");
  expect(admission).toContain("registry/test-app-builds.json");
  expect(admission).toContain('[[ "$SOURCE" == "$tip" ]]');
  expect(build).toContain('[[ "$(git rev-parse HEAD)" == "$SOURCE" ]]');
  expect(build).toContain('node "packages/$APP/build/install-hosted.mjs"');
  expect(build).toContain('npm run "build:$APP:hosted"');
  expect(build).toContain("include-hidden-files: true");
  const { game, motion } = JSON.parse(readFileSync("registry/test-app-builds.json", "utf8"));
  expect(game).toMatchObject({ repository: "nexu-io/opengame", branch: "main" });
  expect(motion).toMatchObject({ repository: "nexu-io/openmotion", branch: "pilot/mfe" });
  expect(build).toMatch(
    /if \[\[ "\$APP" == motion \]\]; then[^]*npm ci[^]*npm run build:motion[^]*npm run test:motion[^]*pnpm install --frozen-lockfile[^]*compose:motion --motion-dir product --mode distribution --source "\$SOURCE"[^]*--artifact product\/packages\/motion\/out\/hosted\/dist/,
  );
  expect(attest).toMatch(
    /--environment test[^]*check-motion-startup\.ts[^]*actions\/attest-build-provenance@/,
  );
  expect(attest).toContain("needs: build");
  expect(attest).toContain("github.event_name == 'workflow_dispatch'");
  expect(attest).toContain("build-test-app.yml@refs/heads/main");
  expect(attest).not.toMatch(/npm run|working-directory: product|repository: \$\{\{/);
  expect(attest).toMatch(
    /actions\/download-artifact@[^]*motion-release\.ts pack --app "\$APP" --source "\$SOURCE"[^]*actions\/attest-build-provenance@[^]*app-release\/release\.json[^]*gh attestation verify[^]*--source-digest "\$GITHUB_SHA"/,
  );
});

it("isolates the OGSD build from standard publication, fixed Test and registration", () => {
  const caller = readFileSync(join(WORKFLOWS, "publish-gateway-image.yml"), "utf8");
  const workflow = readFileSync(join(WORKFLOWS, "ogsd-gateway.yml"), "utf8");
  const script = readFileSync("scripts/build-ogsd-gateway.sh", "utf8");
  expect(caller).toMatch(
    /^ {6}ogsd_game_host:\n {8}description: .+\n {8}type: boolean\n {8}default: false$/m,
  );
  const [, isolated, normal, bootstrap] = caller.split(/^  (?:ogsd|release|archive-bootstrap):$/m);
  expect(isolated).toContain(
    "inputs.ogsd_game_host && inputs.compose_motion && !inputs.test_remote_host && !inputs.register_fixed_test && !inputs.register_orbit && !inputs.bootstrap_fixed_test",
  );
  expect(isolated).toContain("uses: ./.github/workflows/ogsd-gateway.yml");
  for (const job of [normal, bootstrap]) expect(job).toContain("!inputs.ogsd_game_host");
  expect(workflow).not.toMatch(/register-gateway|gateway-release.yml|ORBIT_|fixed-test/);
  expect(workflow).toContain("bash scripts/build-ogsd-gateway.sh");
  expect(workflow).toContain('test "$DIGEST" = "$ARCHIVED"');
  expect(workflow).toContain('sha256sum "$RUNNER_TEMP/host.json"');
  expect(script).toContain("gateway.args.OD_OGSD_GAME_HOST=1");
  expect(script).toContain("node scripts/verify-remote-host.ts");
  expect(script).not.toContain("OD_TEST_REMOTE_HOST");
  const docker = readFileSync("Dockerfile", "utf8");
  expect(docker).toContain("ARG OD_OGSD_GAME_HOST=0");
  expect(docker).toContain("--mode remote --artifact .compose/ogsd-motion-release");
});

it.each([
  ["motion", "openmotion", "feat/site-merge-motion-origin", "pilot/mfe"],
  ["game", "opengame", "feat/site-merge-1222", "main"],
])(
  "restricts %s to its exact Test branch tip on both runners",
  (app, repository, branch, regular) => {
    using tmp = tempDirectory("test-app-admission-");
    const source = "b".repeat(40);
    const record = (name: string, sha = source) => `${sha}\trefs/heads/${name}\n`;
    const run = (ref: string, expected: string, records = record(expected)) => {
      writeFileSync(
        join(tmp.path, "git"),
        `#!/bin/bash
[[ "$*" == "ls-remote --exit-code https://github.com/nexu-io/${repository}.git refs/heads/${expected}" ]] || exit 1
printf '%s' "$RECORDS"
`,
        { mode: 0o755 },
      );
      return spawnSync("bash", ["scripts/lib/test-app-source.sh"], {
        env: {
          PATH: tmp.path + ":/usr/bin:/bin",
          GITHUB_REF: "refs/heads/" + ref,
          RECORDS: records,
          APP: app,
          SOURCE: source,
          GITHUB_OUTPUT: join(tmp.path, "output"),
        },
      }).status;
    };
    const sm = "feat/site-merge-1222";
    expect(run("main", branch)).not.toBe(0);
    expect(run(sm, regular)).not.toBe(0);
    expect(run("feat/site-merge-other", branch)).not.toBe(0);
    for (const [ref, expected] of [
      ["main", regular],
      [sm, branch],
    ] as const) {
      const exact = record(expected);
      const suffix = record("other/refs/heads/" + expected);
      expect(run(ref, expected, exact)).toBe(0);
      expect(run(ref, expected, suffix)).not.toBe(0);
      expect(run(ref, expected, "")).not.toBe(0);
      expect(run(ref, expected, suffix + exact)).toBe(0);
      expect(run(ref, expected, exact + exact)).not.toBe(0);
      expect(run(ref, expected, record(expected, "a".repeat(40)))).not.toBe(0);
    }
    const workflow = readFileSync(join(WORKFLOWS, "build-test-app.yml"), "utf8");
    expect(workflow.match(/run: bash scripts\/lib\/test-app-source\.sh/g)).toHaveLength(2);
  },
);
