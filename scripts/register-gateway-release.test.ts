import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { sha256, type SymbolManifest } from "./lib/symbol-manifest.ts";
import { tempDirectory } from "./lib/temp-directory.ts";
import { orbitRequestServer } from "./lib/orbit-request-fixture.ts";

const run = promisify(execFile);

it("registers the same gateway digest with a distinct key per target", async () => {
  using dir = tempDirectory("gateway-release-");
  const requests: unknown[] = [];
  await using server = orbitRequestServer(requests, (count) => ({
    status: 201,
    body: { id: `rel_${count}` },
  }));
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;

  const summary = join(dir.path, "summary.md");
  const digest = `sha256:${"a".repeat(64)}`;
  const sha = "b".repeat(40);
  const script = join(import.meta.dirname, "register-gateway-release.sh");
  const env = {
    PATH: `${join(import.meta.dirname, "fixtures/attestation")}:${dirname(process.execPath)}:/usr/bin:/bin`,
    FIXTURE_SIGNER: "gateway-release",
    ALL_PROXY: origin,
    NO_PROXY: "127.0.0.1",
    ORBIT_RELEASE_URL: `${origin}/releases`,
    DIGEST: digest,
    RUNNER_TEMP: dir.path,
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_REPOSITORY: "example/gateway",
    GITHUB_RUN_ID: "42",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_STEP_SUMMARY: summary,
  };

  for (const denial of [
    { FIXTURE_ATTESTATION: "missing" },
    { FIXTURE_SIGNER: "wrong-workflow" },
    { FIXTURE_SOURCE: "c".repeat(40) },
  ]) {
    await expect(
      run("bash", [script], {
        env: { ...env, ORBIT_APP_ID: "test-app", ORBIT_BUILD_TOKEN: "fixture", ...denial },
        timeout: 4_000,
      }),
    ).rejects.toThrow("Gateway provenance verification failed");
  }
  expect(requests).toHaveLength(0);

  const receipt = join(dir.path, "receipt.json");
  writeFileSync(
    receipt,
    JSON.stringify({
      schema: 1,
      release: { product: "shell", digest, source: sha },
      verification: "map-mismatch",
    }),
  );
  for (const [appId, scope] of [
    ["test-app", ""],
    ["production-app", "production-app"],
  ] as const) {
    await run("bash", [script], {
      env: {
        ...env,
        ORBIT_APP_ID: appId,
        ORBIT_BUILD_TOKEN: `${appId}-fixture`,
        ...(scope && { ORBIT_IDEMPOTENCY_SCOPE: scope, SYMBOL_RECEIPT: receipt }),
      },
      timeout: 4_000,
    });
  }

  const expected = {
    method: "POST",
    url: "/releases",
    contentType: "application/json",
    body: {
      sourceRef: "refs/heads/main",
      sourceSha: sha,
      buildId: "example/gateway:42.2",
      buildUrl: "https://github.com/example/gateway/actions/runs/42",
      artifact: { kind: "container", uri: `ghcr.io/nexu-io/od-platform-gateway@${digest}`, digest },
    },
  };
  expect(requests).toEqual([
    {
      ...expected,
      authorization: "Bearer test-app-fixture",
      key: "example/gateway:42.2",
      body: { ...expected.body, appId: "test-app" },
    },
    {
      ...expected,
      authorization: "Bearer production-app-fixture",
      key: "example/gateway:42.2:production-app",
      body: { ...expected.body, appId: "production-app" },
    },
  ]);
  writeFileSync(receipt, "{}");
  await run("bash", [script], {
    env: {
      ...env,
      ORBIT_APP_ID: "test-app",
      ORBIT_BUILD_TOKEN: "test-app-fixture",
      SYMBOL_RECEIPT: receipt,
    },
    timeout: 4_000,
  });
  const manifest: SymbolManifest = {
    schema: 1,
    buildId: "fixture",
    sources: { platform: sha, motion: sha },
    release: { product: "shell", digest, name: `shell@${digest}`, snapshotIds: [] },
    files: {
      "App.js": {
        debugId: randomUUID(),
        jsSha256: sha256("js"),
        mapSha256: sha256("map"),
        owner: "shell",
        url: "/App.js",
      },
    },
  };
  const manifestHash = sha256(JSON.stringify(manifest));
  writeFileSync(
    receipt,
    JSON.stringify({
      schema: 1,
      release: { product: "shell", digest, source: sha },
      verification: "verified",
      manifest,
      manifestSha256: manifestHash,
      sentry: "uploaded",
      archiveSha256: sha256("archive"),
    }),
  );
  for (const [hash, motion, expectedStatus] of [
    [manifestHash, sha, "uploaded"],
    ["c".repeat(64), sha, "map-mismatch"],
    [manifestHash, "d".repeat(40), "release-mismatch"],
  ]) {
    const result = await run("bash", [script], {
      env: {
        ...env,
        ORBIT_APP_ID: "test-app",
        ORBIT_BUILD_TOKEN: "test-app-fixture",
        SYMBOL_RECEIPT: receipt,
        SYMBOL_MANIFEST_SHA256: hash,
        MOTION_SOURCE: motion,
      },
      timeout: 4_000,
    });
    expect(result.stdout).toContain(`Symbol upload audit: shell@${digest}: ${expectedStatus}`);
  }
  expect(requests).toHaveLength(6);
  const priorSha = "d".repeat(40);
  await run("bash", [script], {
    env: {
      ...env,
      ORBIT_APP_ID: "fixed-app",
      ORBIT_BUILD_TOKEN: "fixed-app-fixture",
      ORBIT_IDEMPOTENCY_SCOPE: "fixed-app",
      ORBIT_RELEASE_SOURCE_SHA: priorSha,
      ORBIT_RELEASE_BUILD_ID: "example/gateway:17.1",
      ORBIT_RELEASE_BUILD_URL: "https://github.com/example/gateway/actions/runs/17",
    },
    timeout: 4_000,
  });
  expect(requests[6]).toEqual({
    ...expected,
    authorization: "Bearer fixed-app-fixture",
    key: "example/gateway:17.1:fixed-app",
    body: {
      ...expected.body,
      appId: "fixed-app",
      sourceSha: priorSha,
      buildId: "example/gateway:17.1",
      buildUrl: "https://github.com/example/gateway/actions/runs/17",
    },
  });
  const studio = {
    ...env,
    ORBIT_APP_ID: "studio-app",
    ORBIT_IDEMPOTENCY_SCOPE: "studio-app",
    ORBIT_BUILD_TOKEN: "studio-fixture",
    ORBIT_RELEASE_SOURCE_SHA: sha,
    ORBIT_RELEASE_BUILD_ID: expected.body.buildId,
  };
  await expect(run("bash", [script, "studio"], { env: studio, timeout: 4000 })).rejects.toThrow(
    "Gateway provenance verification failed",
  );
  for (const attempt of ["2", "3"]) {
    await run("bash", [script, "studio"], {
      env: { ...studio, FIXTURE_SIGNER: "production-gateway", GITHUB_RUN_ATTEMPT: attempt },
      timeout: 4000,
    });
  }
  const release = {
    ...expected,
    authorization: "Bearer studio-fixture",
    key: "example/gateway:42.2:studio-app",
    body: { ...expected.body, appId: "studio-app" },
  };
  expect(requests.slice(7)).toEqual([release, release]);
  const summaryText = readFileSync(summary, "utf8");
  for (const warning of ["missing-receipt", "map-mismatch", "missing-metadata"]) {
    expect(summaryText).toContain(`shell@${digest}: ${warning}`);
  }
  expect(summaryText).toContain(`\`rel_1\` for \`${digest}\`.`);
  expect(summaryText).toContain(`\`rel_2\` for \`${digest}\`.`);
});
