import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { parse } from "yaml";
import { checkWorkflows } from "../check-workflow-permissions.ts";
import { registerProductionHost } from "./register-production-host.ts";

const reply = vi.hoisted(() => vi.fn<(method: string, url: string) => IncomingMessage | Error>());
vi.mock("node:https", () => ({
  request: (
    url: string,
    options: { method: string },
    receive: (response: IncomingMessage) => void,
  ) => {
    const request = new EventEmitter();
    return Object.assign(request, {
      end() {
        const result = reply(options.method, url);
        if (result instanceof Error) queueMicrotask(() => request.emit("error", result));
        else receive(result);
      },
    });
  },
}));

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

it("defaults to workflow checks and passes the explicit mode only to registration", () => {
  const { on, jobs } = parse(text);
  expect(on.workflow_dispatch.inputs.management_checks).toMatchObject({
    type: "choice",
    required: true,
    default: "workflow",
    options: ["workflow", "operator"],
  });
  const step = jobs.register.steps.at(-1);
  expect(step.env.MANAGEMENT_CHECKS).toBe("${{ inputs.management_checks }}");
  expect(step.env.ORBIT_HOST_READER).toBe(
    "${{ inputs.management_checks == 'workflow' && secrets.ORBIT_HOST_READER || '' }}",
  );
  expect(step.env.ORBIT_HOST_SPONSOR).toBe(
    "${{ inputs.management_checks == 'workflow' && vars.ORBIT_HOST_SPONSOR || '' }}",
  );
  expect(step.run).toContain('"$SMOKED" "$MANAGEMENT_CHECKS" >> "$GITHUB_STEP_SUMMARY"');
  expect(JSON.stringify([jobs.verify, jobs.smoke, jobs.archive])).not.toContain(
    "management_checks",
  );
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
  let active = 0;
  let peak = 0;
  const run = (postError?: Error) =>
    registerProductionHost(args, access, async (url, init) => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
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
  return {
    args,
    history,
    targets,
    after,
    deployments,
    reads,
    writes,
    run,
    result,
    peak: () => peak,
  };
}

const buildOnly = { ...access, reader: "", sponsor: "" };
const registrationUrl = "https://orbit.powerformer.com/api/automation/v1/releases";

function expectedWrites(app: string) {
  return [
    {
      url: registrationUrl,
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
  ];
}

it.each([gateway, cover])(
  "registers only %s with the original build identity and app key",
  async (app) => {
    const test = fixture(app);
    test.history.set(app === gateway ? cover : gateway, [row(app === gateway ? cover : gateway)]);
    await expect(test.run()).resolves.toBe("rel_42");
    expect(test.peak()).toBe(1);
    expect(test.reads).toEqual(
      [gateway, cover].flatMap((id) => [
        `https://orbit.powerformer.net/api/v1/apps/${id}`,
        `https://orbit.powerformer.net/api/v1/deployments?appId=${id}&limit=100&offset=0`,
      ]),
    );
    expect(test.writes).toEqual(expectedWrites(app));
  },
);

it.each([gateway, cover])(
  "operator posts once for %s without a management reader and marks the receipt",
  async (app) => {
    using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    using summary = vi.spyOn(console, "log").mockImplementation(() => {});
    const args = [...fixture(app).args, "operator"];
    reply.mockReset().mockReturnValueOnce(response(201, JSON.stringify(row(app))));
    await expect(registerProductionHost(args, buildOnly)).resolves.toBe("rel_42");
    expect(reply.mock.calls).toEqual([["POST", registrationUrl]]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        /^::warning::management_checks=operator.*internal network before and after registration.*freeze in place/,
      ),
    );
    expect(warn).toHaveBeenCalledBefore(reply);
    expect(summary).toHaveBeenCalledExactlyOnceWith("management_checks=operator");
    expect(reply).toHaveBeenCalledBefore(summary);
  },
);

it("keeps the original build identity and destination key with operator checks", async () => {
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using summary = vi.spyOn(console, "log").mockImplementation(() => {});
  const test = fixture(cover);
  test.args.push("operator");
  await expect(test.run()).resolves.toBe("rel_42");
  expect(test.writes).toEqual(expectedWrites(cover));
  expect(warn).toHaveBeenCalledOnce();
  expect(summary).toHaveBeenCalledOnce();
});

it.each([
  new Error("disconnected before headers"),
  response(201, "unreadable"),
  response(403, '{"code":"denied"}'),
])("operator stops on an uncertain POST without retrying or issuing a receipt", async (failure) => {
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using summary = vi.spyOn(console, "log").mockImplementation(() => {});
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  reply.mockReset().mockReturnValueOnce(failure);
  await expect(
    registerProductionHost([...fixture().args, "operator"], buildOnly),
  ).rejects.toStrictEqual(new Error(unknownOutcome(gateway)));
  expect(reply.mock.calls).toEqual([["POST", registrationUrl]]);
  expect(warn).toHaveBeenCalledOnce();
  expect(error).toHaveBeenLastCalledWith("::error::" + unknownOutcome(gateway));
  expect(summary).not.toHaveBeenCalled();
});

it("operator still rejects a conflicting release response", async () => {
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using summary = vi.spyOn(console, "log").mockImplementation(() => {});
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  reply.mockReset().mockReturnValueOnce(response(201, JSON.stringify(row(cover))));
  await expect(registerProductionHost([...fixture().args, "operator"], buildOnly)).rejects.toThrow(
    "Conflicting Orbit release receipt",
  );
  expect(reply.mock.calls).toEqual([["POST", registrationUrl]]);
  expect(warn).toHaveBeenCalledOnce();
  expect(error).toHaveBeenCalledWith(expect.stringMatching(/^::error::STOP/));
  expect(summary).not.toHaveBeenCalled();
});

it("rejects unknown modes, missing credentials and mismatched operator evidence before any request", async () => {
  reply.mockReset();
  const { args } = fixture();
  for (const mode of ["Operator", "invalid", ""]) {
    await expect(registerProductionHost([...args, mode], access)).rejects.toThrow(
      "management_checks",
    );
  }
  await expect(registerProductionHost(args, buildOnly)).rejects.toThrow("sponsored reader");
  await expect(registerProductionHost([...args, "workflow"], buildOnly)).rejects.toThrow(
    "sponsored reader",
  );
  await expect(
    registerProductionHost([...args, "operator"], { ...buildOnly, build: "" }),
  ).rejects.toThrow("build token");
  for (const index of [3, 4, 5, 6]) {
    await expect(
      registerProductionHost([...args.with(index, "wrong"), "operator"], buildOnly),
    ).rejects.toThrow("Invalid production host");
  }
  expect(reply).not.toHaveBeenCalled();
});

it("never falls back to operator when the workflow reader gets a 403", async () => {
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  reply
    .mockReset()
    .mockReturnValueOnce(response(403, "<html>blocked</html>", { "content-type": "text/html" }));
  await expect(registerProductionHost([...fixture().args, "workflow"], access)).rejects.toThrow(
    "HTTP 403",
  );
  expect(reply.mock.calls.map(([method]) => method)).toEqual(["GET"]);
  expect(error).toHaveBeenCalledOnce();
  expect(warn).not.toHaveBeenCalled();
});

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

function unknownOutcome(app: string) {
  return `STOP. Registration outcome unknown for ${app}, build ${buildId}, digest ${digest}. Keep the configuration freeze in place. Post-registration checks did not run. Use read-only Orbit access to check releases and deployments for both the gateway and Cover before deciding whether to retry.`;
}

it.each([
  new DOMException("Request timed out", "TimeoutError"),
  new SyntaxError("Unreadable response body"),
])("requires read-only reconciliation after a POST $name", async (failure) => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const test = fixture(cover);
  await expect(test.run(failure)).rejects.toThrow("Registration outcome unknown");
  expect(error).toHaveBeenCalledExactlyOnceWith("::error::" + unknownOutcome(cover));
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

function response(status: number, body: string, headers: Record<string, string> = {}) {
  const message = new IncomingMessage(new Socket());
  message.statusCode = status;
  message.headers = { "content-type": "application/json; charset=utf-8", ...headers };
  message.complete = true;
  message.push(Buffer.from(body));
  message.push(null);
  return message;
}

function preflight() {
  const test = fixture();
  return [
    response(200, '{"items":[]}'),
    response(200, '{"items":[]}'),
    ...[gateway, cover].map((id) =>
      response(
        200,
        JSON.stringify({
          app: { id, archived_at: null },
          targets: test.targets.filter((target) => target.app_id === id),
        }),
      ),
    ),
  ];
}

function runWithResponses(...responses: (IncomingMessage | Error)[]) {
  reply.mockReset();
  for (const message of responses) reply.mockReturnValueOnce(message);
  return registerProductionHost(fixture().args, access);
}

it.each([
  {
    phase: "preflight",
    setup: () => [response(200, '{"items":[]}')],
    methods: ["GET", "GET"],
    message: "Orbit request failed before receiving a response",
    diagnostics: [],
  },
  {
    phase: "POST",
    setup: preflight,
    methods: ["GET", "GET", "GET", "GET", "POST"],
    message: unknownOutcome(gateway),
    diagnostics: [["::error::" + unknownOutcome(gateway)]],
  },
])(
  "stops without retrying or leaking a $phase transport error before headers",
  async ({ setup, methods, message, diagnostics }) => {
    using error = vi.spyOn(console, "error").mockImplementation(() => {});
    using log = vi.spyOn(console, "log").mockImplementation(() => {});
    using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = new Error(`socket reset ${JSON.stringify(access)}\n::warning::private details`);
    await expect(runWithResponses(...setup(), failure)).rejects.toStrictEqual(new Error(message));
    expect(reply.mock.calls.map(([method]) => method)).toEqual(methods);
    expect(error.mock.calls).toEqual(diagnostics);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  },
);

it("limits Cover history failure diagnostics to safe fields and stops before POST", async () => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const code = "permission_denied_" + "x".repeat(60);
  const denied = response(403, JSON.stringify({ code, message: "private details", ...access }), {
    server: "cloudflare",
    "cf-ray": "abc123-SJC",
    "set-cookie": "private cookie",
    "x-jarvis-agent-token": access.reader,
  });
  await expect(runWithResponses(response(200, '{"items":[]}'), denied)).rejects.toThrow("HTTP 403");
  expect(reply.mock.calls).toEqual(
    [gateway, cover].map((id) => [
      "GET",
      `https://orbit.powerformer.net/api/v1/apps/${id}/releases?limit=100&offset=0`,
    ]),
  );
  expect(error).toHaveBeenCalledExactlyOnceWith(
    "Orbit request failed " +
      JSON.stringify({
        status: 403,
        "content-type": "application/json",
        server: "cloudflare",
        "cf-ray": "abc123-SJC",
        code: code.slice(0, 64),
      }),
  );
});

it.each([
  ["text/html", "<html>private response</html>"],
  ["application/json", '{"message":"private response","code":'],
  ["application/json", '{"code":"denied\\n::warning::private response"}'],
  ["application/json", '{"code":"denied%0D%0A"}'],
  ["application/json", '{"code":{"message":"private response"}}'],
  ["application/json", JSON.stringify({ code: access.build, message: "private response" })],
  ["application/json", JSON.stringify({ code: "denied", message: "x".repeat(32_768) })],
] as const)("isolates error bodies and reflected credentials for %s", async (type, body) => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const denied = response(403, body, {
    "content-type": type,
    server: access.reader,
    "cf-ray": access.sponsor,
  });
  await expect(runWithResponses(denied)).rejects.toThrow(/^Orbit request failed with HTTP 403$/);
  expect(error).toHaveBeenCalledExactlyOnceWith(
    "Orbit request failed " + JSON.stringify({ status: 403, "content-type": type }),
  );
});

it("drops injected headers and never exposes a successful response's parse error", async () => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const invalid = response(200, "private response", {
    "content-type": "text/html\r\n::warning::unsafe",
    server: "proxy%0A",
    "cf-ray": "ray\u001b[31m",
  });
  await expect(runWithResponses(invalid)).rejects.toThrow(/^Invalid Orbit response$/);
  expect(error).toHaveBeenCalledExactlyOnceWith('Orbit request failed {"status":200}');
});

it("keeps the unknown outcome STOP after a failed POST without retrying", async () => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(
    runWithResponses(...preflight(), response(403, '{"code":"forbidden","message":"private"}')),
  ).rejects.toThrow("Registration outcome unknown");
  expect(reply.mock.calls.map(([method]) => method)).toEqual(["GET", "GET", "GET", "GET", "POST"]);
  expect(error).toHaveBeenNthCalledWith(
    1,
    'Orbit request failed {"status":403,"content-type":"application/json","code":"forbidden"}',
  );
  expect(error).toHaveBeenNthCalledWith(2, expect.stringMatching(/^::error::STOP.*freeze/));
});

it("reports a failed post-check and still checks both apps without another POST", async () => {
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  const setup = preflight();
  await expect(
    runWithResponses(
      ...setup,
      response(201, JSON.stringify(row(gateway))),
      response(403, '{"code":"denied"}'),
      response(200, '{"items":[]}'),
      preflight()[3]!,
      response(200, '{"items":[]}'),
    ),
  ).rejects.toThrow("Cannot confirm autoDeploy off");
  expect(reply.mock.calls.map(([method]) => method)).toEqual([
    "GET",
    "GET",
    "GET",
    "GET",
    "POST",
    "GET",
    "GET",
    "GET",
    "GET",
  ]);
  expect(error).toHaveBeenNthCalledWith(
    1,
    'Orbit request failed {"status":403,"content-type":"application/json","code":"denied"}',
  );
  expect(error).toHaveBeenNthCalledWith(
    2,
    expect.stringMatching(/^::error::STOP after registration POST/),
  );
});

it("keeps malformed nested Orbit JSON out of preflight errors", async () => {
  const test = fixture();
  test.targets[0]!.config_json = "private target details";
  await expect(test.run()).rejects.toThrow(/^Invalid Orbit JSON field$/);
  test.history.set(gateway, [{ ...row(gateway), artifact_json: "private artifact details" }]);
  await expect(test.run()).rejects.toThrow(/^Invalid Orbit JSON field$/);
  expect(test.writes).toEqual([]);
});
