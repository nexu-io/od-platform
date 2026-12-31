import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { tempDirectory } from "./lib/temp-directory.ts";
import { gatewayBuildMismatches, orbitRequestServer } from "./lib/orbit-request-fixture.ts";

const run = promisify(execFile);
const accepted = {
  releaseId: "rel_fixture",
  deploymentId: "dep_fixture",
  status: "queued",
  generation: 2,
  blockedReason: null,
};
const digest = `sha256:${"a".repeat(64)}`;
const sha = "b".repeat(40);
const script = join(import.meta.dirname, "publish-fixed-test-release.sh");

it("publishes only the exact archived digest to the Test target and records the receipt", async () => {
  using dir = tempDirectory("gateway-publication-");
  const requests: unknown[] = [];
  let reply: { status: number; body: unknown } = { status: 202, body: accepted };
  await using server = orbitRequestServer(requests, () => reply);
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const endpoint = new URL(`${origin}/api/automation/v1/publications`);
  const summary = join(dir.path, "summary.md");
  const output = join(dir.path, "output");
  const evidence = join(dir.path, "fixed-test-publication-evidence.json");
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    GITHUB_REPOSITORY_ID: "1482228800",
    GITHUB_WORKFLOW_REF:
      "nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main",
    VERIFIED_BUILD: "gateway-release:push:" + sha + ":nexu-io/od-platform:42.2:" + digest,
    ALL_PROXY: origin,
    NO_PROXY: "127.0.0.1",
    ORBIT_PUBLICATION_URL: endpoint.href,
    ORBIT_APP_ID: "app_fixed_test",
    ORBIT_BUILD_TOKEN: "fixture-only",
    DIGEST: digest,
    ARCHIVED_DIGEST: digest,
    RUNNER_TEMP: dir.path,
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "nexu-io/od-platform",
    GITHUB_RUN_ID: "42",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: output,
  };

  writeFileSync(evidence, "{}");
  // No deployment request or summary when the image, archive, or event is wrong.
  for (const overrides of [
    { ARCHIVED_DIGEST: "" },
    { ARCHIVED_DIGEST: `sha256:${"f".repeat(64)}` },
    { DIGEST: "main", ARCHIVED_DIGEST: "main" },
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_REF: "refs/heads/not-main" },
    { GITHUB_SHA: "not-a-commit" },
  ]) {
    await expect(
      run("bash", [script], { env: { ...env, ...overrides }, timeout: 4_000 }),
    ).rejects.toThrow(/Fixed Test auto-publication requires|Invalid release source SHA/);
  }
  expect(requests).toHaveLength(0);
  expect(existsSync(summary)).toBe(false);
  expect(existsSync(evidence)).toBe(false);

  for (const denial of gatewayBuildMismatches(env)) {
    await expect(
      run("bash", [script], { env: { ...env, ...denial }, timeout: 4_000 }),
    ).rejects.toThrow("Gateway provenance verification failed");
  }
  expect(requests).toHaveLength(0);
  expect(existsSync(evidence)).toBe(false);

  const request = {
    method: "POST",
    url: endpoint.pathname,
    contentType: "application/json",
    authorization: "Bearer fixture-only",
    key: "nexu-io/od-platform:42.2:app_fixed_test",
    body: {
      app: "app_fixed_test",
      environment: "test",
      sourceRef: "refs/heads/main",
      sourceSha: sha,
      buildId: "nexu-io/od-platform:42.2",
      buildUrl: "https://github.com/nexu-io/od-platform/actions/runs/42",
      artifact: { kind: "container", uri: `ghcr.io/nexu-io/od-platform-gateway@${digest}`, digest },
    },
  };

  // A busy HTTP response is not retried; an operator can inspect the real lock.
  for (const body of [
    { id: accepted.releaseId },
    { ...accepted, status: "pending", generation: null, blockedReason: "Diff incomplete" },
    { ...accepted, status: "failed" },
    { ...accepted, status: "unknown" },
    { ...accepted, generation: 0 },
    { ...accepted, deploymentId: "<invalid>" },
    { ...accepted, blockedReason: "blocked" },
  ]) {
    reply = { status: 202, body };
    await expect(run("bash", [script], { env, timeout: 4_000 })).rejects.toThrow(
      "Orbit fixed Test did not return an unblocked deployment receipt",
    );
  }
  const conflict = {
    code: "target_busy",
    message: "untrusted response",
    traceId: "ea94e621-a29d-43c0-aede-b18323c28369",
  };
  const raw = JSON.stringify(conflict);
  const failures = [
    { status: 503, body: conflict },
    { status: 403, body: { ...conflict, code: "auto_deploy_disabled" } },
    { status: 409, body: { ...accepted, digest, message: "target_busy" } },
    ...[
      { ...conflict, code: "idempotency_mismatch" },
      { ...conflict, code: "target_busy\n" },
      { ...conflict, errors: [{ code: "denied" }] },
      { ...conflict, code: "auto_deploy_disabled", status: "failed", error: "denied" },
      { ...conflict, details: { code: "denied" } },
      { ...conflict, message: " " },
      { ...conflict, traceId: "invalid" },
      { code: conflict.code },
      null,
      Buffer.from(raw.replace("{", '{"code":"denied",')),
      Buffer.from(raw.replace("{", '{"message":"other",')),
      Buffer.from(raw.replace('"untrusted response"', "NaN")),
      Buffer.from(raw + raw),
    ].map((body) => ({ status: 409, body })),
  ];
  for (const failure of failures) {
    reply = failure;
    writeFileSync(evidence, "{}");
    await expect(run("bash", [script], { env, timeout: 4_000 })).rejects.toThrow(
      `Orbit fixed Test publication returned HTTP ${failure.status}`,
    );
    expect(existsSync(evidence)).toBe(false);
  }
  expect(requests).toHaveLength(7 + failures.length);
  expect(existsSync(output)).toBe(false);
  expect(
    requests.every((received) => JSON.stringify(received) === JSON.stringify(requests[0])),
  ).toBe(true);
  expect(requests[0]).toEqual(request);
  expect(existsSync(summary)).toBe(false);
  expect(existsSync(evidence)).toBe(false);

  for (const [code, reason, attempt] of [
    ["auto_deploy_disabled", "Test auto-deployment is disabled", "3"],
    ["target_busy", "an active operation holds the Test target lock", "4"],
  ] as const) {
    reply = { status: 409, body: { ...conflict, code } };
    writeFileSync(evidence, "{}");
    const before = requests.length;
    const skipped = await run("bash", [script], {
      env: { ...env, GITHUB_RUN_ATTEMPT: attempt },
      timeout: 4_000,
    });
    expect(requests).toHaveLength(before + 1);
    expect(requests.at(-1)).toMatchObject({
      body: { buildId: `nexu-io/od-platform:42.${attempt}` },
    });
    expect(skipped.stderr).toBe("");
    expect(skipped.stdout).toContain(`skipped (HTTP 409): ${reason}`);
    expect(skipped.stdout).not.toContain("untrusted response");
    expect(readFileSync(summary, "utf8")).toBe(skipped.stdout);
    expect(readFileSync(output, "utf8")).toBe("skipped=true\n");
    expect(existsSync(evidence)).toBe(false);
    writeFileSync(summary, "");
    writeFileSync(output, "");
  }

  reply = { status: 202, body: accepted };
  const result = await run("bash", [script], { env, timeout: 4_000 });
  expect(requests).toHaveLength(7 + failures.length + 3);
  expect(requests.at(-1)).toEqual(request);
  expect(readFileSync(output, "utf8")).toBe("");
  expect(result.stdout).toContain("deployment `dep_fixture`, receipt `queued`, generation `2`");
  const receipt = JSON.parse(readFileSync(evidence, "utf8"));
  expect(receipt).toEqual({
    ...request.body,
    schema: 1,
    releaseId: accepted.releaseId,
    deploymentId: accepted.deploymentId,
    status: accepted.status,
    generation: accepted.generation,
    registeredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
  });
  expect(result.stdout).toContain(`Fixed Test publication receipt: ${JSON.stringify(receipt)}`);
  const text = readFileSync(summary, "utf8");
  expect(text).toContain(`Release \`rel_fixture\` for \`${digest}\``);
  expect(text).toContain("Actual deployment health must be checked in Orbit.");
  expect(text).not.toContain(env.ORBIT_BUILD_TOKEN);
});
