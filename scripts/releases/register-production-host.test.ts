import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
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
  const writes: unknown[] = [];
  const result = row(app);
  const args = [source, "42", "2", app, digest, digest, digest];
  const run = () =>
    registerProductionHost(args, access, async (url, init) => {
      if (init.body) {
        writes.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return result;
      }
      expect(init.headers).toEqual({
        "X-Jarvis-Agent-Token": "read",
        "X-Jarvis-Sponsor": "sponsor",
        "Cache-Control": "no-cache",
      });
      const { pathname, origin, searchParams } = new URL(url);
      expect(origin).toBe("https://orbit.powerformer.net");
      const id = pathname.split("/")[4]!;
      expect([gateway, cover]).toContain(id);
      if (pathname.endsWith("/releases")) {
        const offset = Number(searchParams.get("offset"));
        return { items: (history.get(id) ?? []).slice(offset, offset + 100) };
      }
      return { app: { id, archived_at: null }, targets: targets.filter((t) => t.app_id === id) };
    });
  return { args, history, targets, writes, run, result };
}

it.each([gateway, cover])(
  "registers only %s with the original build identity and app key",
  async (app) => {
    const test = fixture(app);
    test.history.set(app === gateway ? cover : gateway, [row(app === gateway ? cover : gateway)]);
    await expect(test.run()).resolves.toBe("rel_42");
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

it.each([3, 4, 5, 6])(
  "rejects a foreign destination or mismatched image evidence at %i",
  async (index) => {
    const test = fixture();
    test.args[index] = "sha256:" + "f".repeat(64);
    await expect(test.run()).rejects.toThrow("Invalid production host");
    expect(test.writes).toEqual([]);
  },
);

it("checks the response even when registration returns success", async () => {
  const test = fixture();
  test.result.app_id = cover;
  await expect(test.run()).rejects.toThrow("Conflicting");
});
