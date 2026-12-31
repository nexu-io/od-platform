import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { checkWorkflows } from "./check-workflow-permissions.ts";

const checkout = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const steps = [{ uses: checkout, with: { "persist-credentials": false } }];
function check(job: object, changes: object = {}) {
  return checkWorkflows(
    new Map([
      [
        "ci.yml",
        JSON.stringify({
          on: ["pull_request", "merge_group"],
          permissions: { contents: "read" },
          jobs: { build: { steps, ...job } },
          ...changes,
        }),
      ],
    ]),
  );
}
it("accepts explicit read-only checks and a main push only verification", () => {
  expect(check({})).toEqual([]);
  const verify = { steps, permissions: { contents: "read" } };
  const job = {
    ...verify,
    if: "github.event_name == 'push' && github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform'",
  };
  expect(check({}, { jobs: { "verify-motion": job } })).toEqual([]);
  expect(check({}, { jobs: { "verify-motion": verify } })).not.toEqual([]);
  for (const key of ["attestations", "id-token"]) {
    const privileged = { ...job, permissions: { [key]: "write" } };
    expect(check({}, { jobs: { "verify-motion": privileged } })).not.toEqual([]);
  }
});
it("requires the exact non-deploying orbit-test environment only on fixed Test registration", () => {
  const name = "gateway-release.yml";
  const workflow = parse(readFileSync(`.github/workflows/${name}`, "utf8"));
  const { register, "register-fixed-test": fixed } = workflow.jobs;
  const inspect = (job: object, other = register) =>
    checkWorkflows(
      new Map([
        [
          name,
          JSON.stringify({ ...workflow, jobs: { register: other, "register-fixed-test": job } }),
        ],
      ]),
    );
  expect(inspect(fixed)).toEqual([]);
  for (const environment of [
    "orbit-test",
    { name: "another-environment", deployment: false },
    { name: "orbit-test" },
    { name: "orbit-test", deployment: true },
    { name: "orbit-test", deployment: "false" },
    { name: "orbit-test", deployment: false, url: "https://example.com" },
  ]) {
    expect(inspect({ ...fixed, environment })).toEqual([
      "gateway-release.yml/register-fixed-test: unexpected environment",
    ]);
  }
  expect(inspect(fixed, { ...register, environment: fixed.environment })).toEqual([
    "gateway-release.yml/register: unexpected environment",
  ]);
  expect(inspect({ ...fixed, permissions: { contents: "write" } })).toEqual([
    "gateway-release.yml/register-fixed-test: unexpected job permission",
  ]);
});

it("limits Actions history access to read-only on the advisory job", () => {
  const history = (actions: string) =>
    check(
      {},
      { jobs: { "harness-history": { steps, permissions: { contents: "read", actions } } } },
    );
  expect(history("read")).toEqual([]);
  expect(history("write")).not.toEqual([]);
  expect(check({ permissions: { actions: "read" } })).not.toEqual([]);
});
it.each([
  { permissions: "write-all" },
  { permissions: { contents: "write" } },
  { permissions: { "id-token": "write" } },
  { permissions: { actions: "read" } },
  { Permissions: { contents: "write" } },
  { environment: "prod" },
  { secrets: "inherit" },
  { env: { NAME: "${{ secrets.EXAMPLE }}" } },
  { steps: [{ uses: checkout }] },
  { steps: [{ uses: checkout, with: { "persist-credentials": true } }] },
  { steps: [{ uses: "actions/checkout@v6" }] },
  { steps: [{ uses: "other/checkout@" + "a".repeat(40) }] },
  { steps: [{ uses: "./local" }] },
  { steps: [{ run: "echo ok", env: { NAME: "${{ secrets['EXAMPLE'] }}" } }] },
  {
    steps: [
      { uses: "aws-actions/configure-aws-credentials@dc15517bef6b1d2dbba9c6871a971c61ecfbc08e" },
    ],
  },
  { uses: "./.github/workflows/gateway-release.yml" },
  { uses: "nexu-io/od-harness/.github/workflows/gates.yml@v2" },
])("rejects unsafe jobs %j", (job) => {
  expect(check(job)).not.toEqual([]);
});

it.each([
  { permissions: "read-all" },
  { permissions: null },
  { permissions: { issues: "read" } },
  { on: "pull_request_target" },
  { on: ["workflow_run"] },
  { env: { NAME: "${{ secrets.EXAMPLE }}" } },
])("rejects unsafe workflow defaults %j", (fields) => {
  expect(check({}, fields)).not.toEqual([]);
});

it("checks a reusable job even with a reviewed caller and rejects missing callees", () => {
  const files = new Map([
    [
      "release.yml",
      JSON.stringify({
        on: { push: { tags: ["v[0-9]+.[0-9]+.[0-9]+*"] } },
        permissions: {},
        jobs: {
          "archive-index": {
            if: "github.repository == 'nexu-io/od-platform'",
            permissions: { contents: "write" },
            uses: "./.github/workflows/archive-contract-index.yml",
          },
        },
      }),
    ],
  ]);
  expect(checkWorkflows(files)).not.toEqual([]);
  for (const scope of ["contents", "packages"]) {
    files.set(
      "archive-contract-index.yml",
      JSON.stringify({
        on: "workflow_call",
        permissions: {},
        jobs: {
          archive: {
            steps,
            if: "github.repository == 'nexu-io/od-platform' && github.event_name == 'push' && ((startsWith(github.ref, 'refs/tags/v') && github.workflow_ref == format('nexu-io/od-platform/.github/workflows/release.yml@{0}', github.ref)) || (startsWith(github.ref, 'refs/tags/dev-runtime-v') && github.workflow_ref == format('nexu-io/od-platform/.github/workflows/release-dev-runtime.yml@{0}', github.ref)))",
            permissions: { [scope]: "write" },
          },
        },
      }),
    );
    expect(checkWorkflows(files).length).toBe(scope === "contents" ? 0 : 1);
  }
});

it("does not accept malformed, duplicate or aliased documents or echo their contents", () => {
  for (const text of [
    "on: [",
    "permissions: {}\npermissions: {}",
    "on: &alias pull_request\njobs: *alias",
  ]) {
    expect(checkWorkflows(new Map([["ci.yml", text]]))).toEqual(["ci.yml: invalid YAML"]);
  }
  expect(checkWorkflows(new Map())).not.toEqual([]);
});

const trusted = "github.ref == 'refs/heads/main' && github.repository == 'nexu-io/od-platform'";
it.each([
  "${{ false }} && " + trusted,
  "!(false && " + trusted + " && false)",
  trusted + " || true",
])("rejects unreviewed guard expressions %s", (condition) => {
  const build = { steps, if: condition, permissions: { "id-token": "write" } };
  const text = JSON.stringify({ on: "workflow_dispatch", permissions: {}, jobs: { build } });
  expect(checkWorkflows(new Map([["pr-preview-build.yml", text]]))).not.toEqual([]);
});

it.each(["contract-candidate.yml", "extra.yml"])(
  "rejects unexpected role and secret access in %s",
  (file) => {
    for (const step of [
      { run: "echo ok", env: { TOKEN: "${{ secrets.EXAMPLE }}" } },
      {
        uses: "aws-actions/configure-aws-credentials@dc15517bef6b1d2dbba9c6871a971c61ecfbc08e",
        with: { "role-to-assume": "untrusted" },
      },
    ]) {
      const text = JSON.stringify({
        on: file === "extra.yml" ? "workflow_dispatch" : "workflow_run",
        permissions: {},
        jobs: { candidate: { steps: [step] } },
      });
      expect(checkWorkflows(new Map([[file, text]]))).not.toEqual([]);
    }
  },
);

it("permits only the read-only CI observation call to the PR compatibility matrix", () => {
  const permissions = { contents: "read" };
  const caller = { uses: "./.github/workflows/compat-matrix.yml", with: { observe: true } };
  const on = {
    pull_request: null,
    workflow_dispatch: null,
    workflow_call: { inputs: { observe: { type: "boolean", default: false } } },
  };
  const testCall = (job = {}, smoke = {}, triggers: object = on, name = "consumer-smoke") =>
    checkWorkflows(
      new Map([
        [
          "ci.yml",
          JSON.stringify({
            permissions,
            on: ["pull_request", "merge_group", "push"],
            jobs: { [name]: { ...caller, ...job } },
          }),
        ],
        [
          "compat-matrix.yml",
          JSON.stringify({
            permissions,
            on: triggers,
            jobs: { smoke: { steps, ...smoke } },
          }),
        ],
      ]),
    );
  expect(testCall()).toEqual([]);
  expect(testCall({}, {}, on, "other")).not.toEqual([]);
  expect(testCall({ uses: "./.github/workflows/gateway-release.yml" })).not.toEqual([]);
  expect(testCall({ with: { observe: false } })).not.toEqual([]);
  expect(testCall({ secrets: "inherit" })).not.toEqual([]);
  expect(testCall({ permissions: { contents: "write" } })).not.toEqual([]);
  expect(testCall({}, { permissions: { "id-token": "write" } })).not.toEqual([]);
  expect(testCall({}, { environment: "prod" })).not.toEqual([]);
  const workflow_call = { inputs: { observe: { type: "boolean", default: true } } };
  expect(testCall({}, {}, { ...on, workflow_call })).not.toEqual([]);
  expect(testCall({}, {}, { ...on, pull_request_target: null })).not.toEqual([]);
});
