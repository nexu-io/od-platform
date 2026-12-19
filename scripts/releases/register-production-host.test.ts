import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";
import { checkWorkflows } from "../check-workflow-permissions.ts";
import { registerProductionHost } from "./register-production-host.ts";

const gateway = "app_3c25fc36b31149c5a31a993e0ab9ba64";
const cover = "app_134d01e0a32c4d94b14ee2371d3410e1";
const source = "b".repeat(40);
const digest = "sha256:" + "a".repeat(64);
const buildId = "nexu-io/od-platform:42.2";
const buildUrl = "https://github.com/nexu-io/od-platform/actions/runs/42";
const artifact = {
  kind: "container",
  digest,
  uri: "ghcr.io/nexu-io/od-platform-gateway@" + digest,
};
const access = { reader: "read", sponsor: "sponsor", build: "build" };
const name = "register-production-host.yml";
const archive = "archive-gateway-assets.yml";
const workflow = (path: string) => readFileSync(".github/workflows/" + path, "utf8");
const text = workflow(name);

it("only allows a main dispatch to smoke and archive the verified digest before registration", () => {
  const check = (body: string, callee = workflow(archive)) =>
    checkWorkflows(
      new Map([
        [name, body],
        [archive, callee],
      ]),
    );
  expect(check(text)).toEqual([]);
  const { on, jobs } = parse(text);
  expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
  expect(on.workflow_dispatch.inputs.destination.options).toEqual([gateway, cover]);
  expect(jobs.smoke.permissions).toEqual({});
  expect(jobs.smoke.steps[0].run).toContain("--network none");
  expect(jobs.smoke.steps[0].env).toEqual({ DIGEST: "${{ needs.verify.outputs.digest }}" });
  expect(jobs.archive.with.digest).toBe("${{ needs.verify.outputs.digest }}");
  expect(jobs.register.needs).toEqual(["verify", "smoke", "archive"]);
  expect(jobs.register.permissions).toEqual({ contents: "read" });
  expect(text).not.toMatch(
    /attest-build-provenance|docker push|publish-fixed-test|production-releases/,
  );
  for (const bad of [
    text.replace("actions: read", "actions: write"),
    text.replace("workflow_dispatch:", "push:"),
    text.replace("needs.smoke.outputs.digest", "inputs.digest"),
    text.replace("needs.archive.outputs.archived_digest", "inputs.digest"),
    text.replace("ORBIT_OD_COVER_BUILD_TOKEN", "OTHER"),
  ])
    expect(check(bad)).not.toEqual([]);
  expect(check(text, workflow(archive).replaceAll(name, "other.yml"))).not.toEqual([]);
  expect(workflow(archive)).toContain("readback=--read-back");
});

it("runs a case-sensitive main guard before checkout and login", () => {
  const { verify, smoke } = parse(text).jobs;
  const [guard, checkout, login] = verify.steps;
  expect(guard.shell).toBe("bash");
  expect(guard.if).toBeUndefined();
  expect(checkout.uses).toMatch(/^actions\/checkout@/);
  expect(login.run).toContain("docker login");
  expect(smoke.needs).toBe("verify");
  const main = "refs/heads/main";
  const caller = `nexu-io/od-platform/.github/workflows/${name}@`;
  const run = (ref: string, workflowRef: string) =>
    spawnSync("bash", ["-c", guard.run], {
      env: { GITHUB_REF: ref, GITHUB_WORKFLOW_REF: caller + workflowRef },
    }).status;
  expect(run(main, main)).toBe(0);
  expect(run("refs/heads/Main", main)).toBe(1);
  expect(run(main, "refs/heads/Main")).toBe(1);
  expect(run("refs/heads/Main", "refs/heads/Main")).toBe(1);
  const config = parse(workflow(archive)).jobs.archive.steps[0].run;
  expect(config).toContain('"$GITHUB_REF" != refs/heads/main');
  expect(config).toContain(`"$CALLER" == ${caller}${main}`);
});

function row(app: string) {
  return {
    id: "rel_42",
    app_id: app,
    build_id: buildId,
    build_url: buildUrl,
    source_sha: source,
    source_ref: "refs/heads/main",
    digest,
    artifact_json: JSON.stringify(artifact),
    available: 1,
    pr_number: null,
    build_request_id: null,
  };
}

function fixture(app = gateway) {
  const history = new Map<string, unknown[]>();
  const targets = [
    [gateway, "test"],
    [gateway, "prod"],
    [cover, "test"],
  ].map(([app_id, environment_id]) => ({
    app_id,
    environment_id,
    config_json: '{"autoDeploy":"off"}',
  }));
  const after = structuredClone(targets);
  const deployments = new Map<string, unknown[]>();
  const reads: string[] = [];
  const writes: unknown[] = [];
  const result = row(app);
  const args = [source, "42", "2", app, digest, digest, digest];
  const run = (postError?: Error) =>
    registerProductionHost(args, access, async (url, init) => {
      if (init.body) {
        writes.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        if (postError) throw postError;
        return result;
      }
      expect(init.headers).toEqual({
        "X-Jarvis-Agent-Token": "read",
        "X-Jarvis-Sponsor": "sponsor",
        "Cache-Control": "no-cache",
      });
      const { pathname, origin, searchParams } = new URL(url);
      expect(origin).toBe("https://orbit.powerformer.net");
      if (writes.length) reads.push(url);
      const offset = Number(searchParams.get("offset"));
      if (pathname.endsWith("/deployments")) {
        const id = searchParams.get("appId")!;
        return { items: (deployments.get(id) ?? []).slice(offset, offset + 100) };
      }
      const id = pathname.split("/")[4]!;
      expect([gateway, cover]).toContain(id);
      if (pathname.endsWith("/releases")) {
        return { items: (history.get(id) ?? []).slice(offset, offset + 100) };
      }
      const current = writes.length ? after : targets;
      return { app: { id, archived_at: null }, targets: current.filter((t) => t.app_id === id) };
    });
  return { args, history, targets, after, deployments, reads, writes, run, result };
}

it.each([gateway, cover])(
  "registers only %s with the original build identity and app key",
  async (app) => {
    const test = fixture(app);
    test.history.set(app === gateway ? cover : gateway, [row(app === gateway ? cover : gateway)]);
    await expect(test.run()).resolves.toBe("rel_42");
    expect(test.reads.toSorted()).toEqual(
      [gateway, cover]
        .flatMap((id) => [
          `https://orbit.powerformer.net/api/v1/apps/${id}`,
          `https://orbit.powerformer.net/api/v1/deployments?appId=${id}&limit=100&offset=0`,
        ])
        .toSorted(),
    );
    expect(test.writes).toEqual([
      {
        url: "https://orbit.powerformer.com/api/automation/v1/releases",
        headers: {
          Authorization: "Bearer build",
          "Idempotency-Key": buildId + ":" + app,
          "Content-Type": "application/json",
        },
        body: {
          appId: app,
          sourceRef: "refs/heads/main",
          sourceSha: source,
          buildId,
          buildUrl,
          artifact,
        },
      },
    ]);
  },
);

it("reuses an exact receipt after the first page without posting", async () => {
  const test = fixture();
  const old = Array.from({ length: 100 }, (_, i) => ({
    ...row(gateway),
    id: "rel_" + (i + 100),
    build_id: "old",
    digest: "other",
  }));
  test.history.set(gateway, [...old, row(gateway)]);
  await expect(test.run()).resolves.toBe("rel_42");
  expect(test.writes).toEqual([]);
});

it.each([
  { digest: "different" },
  { build_id: "other" },
  { available: 0 },
  { source_sha: "old" },
  { artifact_json: "{}" },
])("blocks conflicts %j", async (patch) => {
  const test = fixture();
  test.history.set(cover, [{ ...row(cover), ...patch }]);
  await expect(test.run()).rejects.toThrow("Conflicting");
  expect(test.writes).toEqual([]);
});

it.each([0, 1, 2])(
  "checks both apps and every target before posting (target %i)",
  async (index) => {
    const test = fixture(cover);
    test.targets[index]!.config_json = '{"autoDeploy":"on_release"}';
    await expect(test.run()).rejects.toThrow("autoDeploy");
    test.targets.splice(index, 1);
    await expect(test.run()).rejects.toThrow("Missing Orbit target");
    expect(test.writes).toEqual([]);
  },
);

it.each([0, 1, 2])("reports target %i changing after the POST", async (index) => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const test = fixture(cover);
  const changed = test.after[index]!;
  changed.config_json = '{"autoDeploy":"on_release"}';
  await expect(test.run()).rejects.toThrow("autoDeploy off for all targets of " + changed.app_id);
  expect(error).toHaveBeenCalledWith(expect.stringMatching(/^::error::STOP .*rel_42/));
  expect(test.writes).toHaveLength(1);
});

it.each([gateway, cover])(
  "detects a deployment for the new release on page two of %s",
  async (app) => {
    using error = vi.spyOn(console, "error").mockImplementation(() => {});
    const test = fixture(app);
    test.deployments.set(
      app,
      Array.from({ length: 101 }, (_, i) => ({
        id: "dep_" + i,
        app_id: app,
        release_id: i === 100 ? "rel_42" : "rel_previous",
      })),
    );
    await expect(test.run()).rejects.toThrow("Unexpected deployment for " + app);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^::error::STOP .*rel_42/));
    expect(test.writes).toHaveLength(1);
  },
);

it("allows unrelated deployments and fails closed on incomplete deployment history", async () => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const test = fixture();
  const old = { id: "dep_1", app_id: cover, release_id: "rel_old" };
  test.deployments.set(cover, [old]);
  await expect(test.run()).resolves.toBe("rel_42");
  expect(error).not.toHaveBeenCalled();
  for (const items of [[old, old], [{ ...old, app_id: gateway }], [{ ...old, release_id: null }]]) {
    const invalid = fixture();
    invalid.deployments.set(cover, items);
    await expect(invalid.run()).rejects.toThrow("Cannot verify deployments for " + cover);
    expect(invalid.writes).toHaveLength(1);
  }
});

it.each([3, 4, 5, 6])(
  "rejects a foreign destination or mismatched image evidence at %i",
  async (index) => {
    const test = fixture();
    test.args[index] = "sha256:" + "f".repeat(64);
    await expect(test.run()).rejects.toThrow("Invalid production host");
    expect(test.writes).toEqual([]);
  },
);

it.each([
  new DOMException("Request timed out", "TimeoutError"),
  new SyntaxError("Unreadable response body"),
])("requires read-only reconciliation after a POST $name", async (failure) => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const test = fixture(cover);
  await expect(test.run(failure)).rejects.toThrow("Registration outcome unknown");
  expect(error).toHaveBeenCalledExactlyOnceWith(
    `::error::STOP. Registration outcome unknown for ${cover}, build ${buildId}, digest ${digest}. Keep the configuration freeze in place. Post-registration checks did not run. Use read-only Orbit access to check releases and deployments for both the gateway and Cover before deciding whether to retry.`,
  );
  expect(test.writes).toHaveLength(1);
  expect(test.reads).toEqual([]);
});

it("rechecks targets and deployments even when the POST receipt conflicts", async () => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const test = fixture();
  test.result.app_id = cover;
  test.after[1]!.config_json = '{"autoDeploy":"on_release"}';
  test.deployments.set(gateway, [{ id: "dep_1", app_id: gateway, release_id: "rel_42" }]);
  await expect(test.run()).rejects.toThrow("Conflicting");
  expect(error).toHaveBeenCalledWith(
    expect.stringMatching(/^::error::STOP .*autoDeploy.*Unexpected deployment/),
  );
  expect(test.reads).toHaveLength(4);
  expect(test.writes).toHaveLength(1);
});
