import { readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parseDocument } from "yaml";
import { workflowGuards } from "./lib/workflow-guards.ts";

const attest = ["id-token", "attestations"];
const publish = [...attest, "packages"];
const index = ["contents"];
const oidc = ["id-token"];
const writes = new Map<string, string[]>([
  ["build-game-test.yml/build", attest],
  ["build-test-app.yml/attest", attest],
  ["ci.yml/attest-motion", attest],
  ["archive-contract-index.yml/archive", index],
  ["archive-gateway-assets.yml/archive", oidc],
  ["gateway-release.yml/publish", publish],
  ["gateway-release.yml/archive", oidc],
  ["register-production-host.yml/archive", oidc],
  ["gateway-release.yml/register", oidc],
  ["pr-preview-build.yml/build", attest],
  ["pr-preview-revoke.yml/revoke", oidc],
  ["revoke-preview-record.yml/revoke", oidc],
  ["publish-design-test-artifacts.yml/publish", attest],
  ["publish-design-test.yml/attest-build", attest],
  ["publish-design-test.yml/publish", attest],
  ["production-gateway.yml/publish", publish],
  ["site-merge-gateway.yml/publish", publish],
  ["publish-gateway-image.yml/production", publish],
  ["publish-gateway-image.yml/production-studio", publish],
  ["ogsd-gateway.yml/publish", publish],
  ["ogsd-gateway.yml/archive", oidc],
  ["publish-gateway-image.yml/ogsd", publish],
  ["publish-gateway-image.yml/release", publish],
  ["publish-gateway-image.yml/archive-bootstrap", oidc],
  ["publish-staging-release.yml/publish", publish],
  ["release-dev-runtime.yml/archive-index", index],
  ["release-dev-runtime.yml/publish", oidc],
  ["release.yml/archive-index", index],
  ["release.yml/publish", oidc],
]);
const reads = new Map<string, string[]>([
  ["publish-gateway-image.yml/review-studio", ["pull-requests"]],
  ["site-merge-gateway.yml/build", ["pull-requests"]],
  ["register-production-host.yml/verify", ["actions", "pull-requests", "attestations", "packages"]],
  ["site-merge-gateway.yml/publish", ["pull-requests"]],
  ["site-merge-gateway.yml/register", ["pull-requests", "packages", "attestations"]],
  ["ci.yml/harness-history", ["actions"]],
  ["contract-candidate.yml/candidate", ["actions", "checks", "pull-requests"]],
  ["pr-preview-build.yml/build", ["actions", "pull-requests"]],
  ["pr-preview-revoke.yml/revoke", ["pull-requests"]],
  ["revoke-preview-record.yml/revoke", ["pull-requests"]],
  ["publish-gateway-image.yml/register-bootstrap", ["attestations"]],
  ["publish-gateway-image.yml/register-studio", ["attestations"]],
  ["gateway-release.yml/register", ["attestations"]],
  ["gateway-release.yml/register-fixed-test", ["attestations"]],
]);
const environments = new Map<string, string | { name: "orbit-test"; deployment: false }>([
  ["release.yml/publish", "npm"],
  ["site-merge-gateway.yml/register", "orbit-test"],
  ["register-production-host.yml/register", "orbit-test"],
  ["release-dev-runtime.yml/publish", "npm"],
  ["gateway-release.yml/register", "orbit-test"],
  ["gateway-release.yml/register-fixed-test", { name: "orbit-test", deployment: false }],
  ["publish-gateway-image.yml/register-bootstrap", "orbit-test"],
  ["publish-gateway-image.yml/register-studio", { name: "orbit-test", deployment: false }],
  ["publish-staging-release.yml/publish", "od-staging-publish"],
  ["publish-design-test-artifacts.yml/publish", "orbit-test-design"],
]);
const observationCaller = "ci.yml/consumer-smoke";
const observationMatrix = "compat-matrix.yml";
const calls = new Map([
  [observationCaller, observationMatrix],
  ["release.yml/archive-index", "archive-contract-index.yml"],
  ["release-dev-runtime.yml/archive-index", "archive-contract-index.yml"],
  ["gateway-release.yml/archive", "archive-gateway-assets.yml"],
  ["register-production-host.yml/archive", "archive-gateway-assets.yml"],
  ["publish-gateway-image.yml/archive-bootstrap", "archive-gateway-assets.yml"],
  ["ogsd-gateway.yml/archive", "archive-gateway-assets.yml"],
  ["publish-gateway-image.yml/production", "production-gateway.yml"],
  ["publish-gateway-image.yml/production-studio", "production-gateway.yml"],
  ["publish-gateway-image.yml/ogsd", "ogsd-gateway.yml"],
  ["publish-gateway-image.yml/release", "gateway-release.yml"],
  ["publish-design-test.yml/publish", "publish-design-test-artifacts.yml"],
  ["pr-preview-revoke.yml/revoke", "revoke-preview-record.yml"],
]);
const harness =
  "nexu-io/od-harness/.github/workflows/gates.yml@b913d40184358a3c77c0995d5bcbcdeaaf6e89f1";
const pins = new Set([
  "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8",
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
  "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
  "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
  "aws-actions/configure-aws-credentials@dc15517bef6b1d2dbba9c6871a971c61ecfbc08e",
  "pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115",
]);
const roleJobs = new Set([
  "archive-gateway-assets.yml/archive",
  "gateway-release.yml/publish",
  "gateway-release.yml/register",
  "publish-design-test-artifacts.yml/publish",
  "publish-staging-release.yml/publish",
  "revoke-preview-record.yml/revoke",
]);
const sentry = ["SENTRY_ORG", "SENTRY_PROJECT", "SENTRY_AUTH_TOKEN"];
const fixed = "ORBIT_OD_PLATFORM_GATEWAY_BUILD_TOKEN";
const design = "OD_DESIGN_TEST_ORBIT_BUILD_TOKEN";
const temporary = "ORBIT_OD_GRA_BUILD_TOKEN";
const secretNames = new Map([
  ["gateway-release.yml/publish", ["GITHUB_TOKEN", ...sentry]],
  ["gateway-release.yml/register", [temporary]],
  ["site-merge-gateway.yml/register", ["ORBIT_SITE_MERGE_BUILD_TOKEN"]],
  ["gateway-release.yml/register-fixed-test", [fixed]],
  [
    "register-production-host.yml/register",
    [fixed, "ORBIT_OD_COVER_BUILD_TOKEN", "ORBIT_HOST_READER"],
  ],
  ["publish-design-test-artifacts.yml/publish", [design]],
  ["publish-design-test.yml/publish", [design]],
  ["publish-gateway-image.yml/release", [...sentry, temporary, fixed]],
  ["publish-gateway-image.yml/register-bootstrap", [fixed]],
  ["publish-gateway-image.yml/register-studio", ["ORBIT_OD_STUDIO_BUILD_TOKEN"]],
  ["publish-staging-release.yml/publish", ["GITHUB_TOKEN", "ORBIT_OD_STAGING_GATEWAY_BUILD_TOKEN"]],
]);

type Mapping = Record<string, unknown>;
function mapping(value: unknown): Mapping {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected mapping");
  return value as Mapping;
}
function policyKeys(value: Mapping) {
  const keys = [
    "on",
    "jobs",
    "permissions",
    "runs-on",
    "steps",
    "secrets",
    "uses",
    "env",
    "with",
    "if",
    "environment",
    "persist-credentials",
  ];
  for (const key of Object.keys(value)) {
    if (keys.includes(key.toLowerCase()) && key !== key.toLowerCase())
      throw new Error("Noncanonical field");
  }
}
function decode(text: string) {
  const doc = parseDocument(text, { uniqueKeys: true, stringKeys: true });
  if (doc.errors.length || doc.warnings.length) throw new Error("Invalid workflow");
  return mapping(doc.toJS({ maxAliasCount: 0 }));
}
function eventNames(value: unknown) {
  const names =
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value
        : Object.keys(mapping(value));
  if (!names.length || names.some((name) => typeof name !== "string" || !/^[a-z_]+$/.test(name)))
    throw new Error("Invalid event");
  return names;
}
function trustedEvents(name: string, events: string[], on: unknown) {
  // The same read-only matrix also runs directly on pull requests.
  if (name === observationMatrix) {
    return (
      isDeepStrictEqual(events.toSorted(), [
        "pull_request",
        "workflow_call",
        "workflow_dispatch",
      ]) &&
      isDeepStrictEqual(mapping(on).workflow_call, {
        inputs: { observe: { type: "boolean", default: false } },
      })
    );
  }
  if ([...calls.values()].includes(name))
    return events.length === 1 && events[0] === "workflow_call";
  if (name === "release.yml" || name === "release-dev-runtime.yml") {
    const prefix = name === "release.yml" ? "v" : "dev-runtime-v";
    const push = mapping(mapping(on).push);
    return (
      events.length === 1 &&
      Object.keys(push).length === 1 &&
      Array.isArray(push.tags) &&
      push.tags.length === 1 &&
      push.tags[0] === prefix + "[0-9]+.[0-9]+.[0-9]+*"
    );
  }
  if (name === "contract-candidate.yml") {
    const trigger = mapping(mapping(on).workflow_run);
    return (
      events.length === 1 &&
      Object.keys(trigger).length === 3 &&
      JSON.stringify(trigger.workflows) === '["CI"]' &&
      JSON.stringify(trigger.types) === '["completed"]' &&
      JSON.stringify(trigger.branches) === '["main"]'
    );
  }
  const eventsByWorkflow = new Map([
    ["build-game-test.yml", ["workflow_dispatch"]],
    ["build-test-app.yml", ["workflow_dispatch"]],
    ["site-merge-gateway.yml", ["workflow_dispatch"]],
    ["register-production-host.yml", ["workflow_dispatch"]],
    ["ci.yml", ["push", "pull_request", "merge_group"]],
    ["pr-preview-build.yml", ["workflow_dispatch"]],
    ["pr-preview-revoke.yml", ["workflow_dispatch", "schedule"]],
    ["publish-design-test.yml", ["workflow_dispatch"]],
    ["publish-staging-release.yml", ["workflow_dispatch"]],
    ["publish-gateway-image.yml", ["workflow_dispatch", "push"]],
  ]);
  const allowed = eventsByWorkflow.get(name) ?? [
    "push",
    "pull_request",
    "merge_group",
    "workflow_dispatch",
    "schedule",
  ];
  return events.every((event) => allowed.includes(event));
}

function permissions(value: unknown, id: string) {
  return Object.entries(mapping(value)).every(
    ([scope, access]) =>
      access === "none" ||
      (access === "read" && (scope === "contents" || reads.get(id)?.includes(scope))) ||
      (access === "write" && writes.get(id)?.includes(scope)),
  );
}
function checkStep(step: Mapping, untrusted: boolean) {
  policyKeys(step);
  if (!Object.hasOwn(step, "uses"))
    return typeof step.run === "string" ? undefined : "invalid step";
  if (
    Object.hasOwn(step, "run") ||
    typeof step.uses !== "string" ||
    !/^[\w/-]+@[0-9a-f]{40}$/.test(step.uses)
  )
    return "unpinned action";
  const source = step.uses.split("@")[0] ?? "";
  if (!pins.has(step.uses)) return "unreviewed action";
  if (step.with) policyKeys(mapping(step.with));
  if (source === "actions/checkout" && mapping(step.with ?? {})["persist-credentials"] !== false)
    return "checkout credentials";
  if (
    untrusted &&
    (source.startsWith("aws-actions/") || source === "actions/attest-build-provenance")
  )
    return "privileged action";
}

function privilegedInputs(id: string, job: Mapping) {
  const allowed = secretNames.get(id);
  if (
    job.secrets &&
    (!allowed || Object.keys(mapping(job.secrets)).some((key) => !allowed.includes(key)))
  )
    return false;
  const text = JSON.stringify([{ ...job, secrets: undefined }, job.secrets]);
  if (!roleJobs.has(id) && /role-to-assume|aws-actions\//i.test(text)) return false;
  const remainder = text.replace(/\bsecrets\.(\w+)\b/gi, (ref: string, name: string) =>
    allowed?.includes(name) ? "" : ref,
  );
  return !/\bsecrets\b/i.test(remainder);
}

const selectableChecks = new Set([
  "ci.yml/browser-dev",
  "ci.yml/browser-preview",
  "ci.yml/compose-motion",
  "ci.yml/release-consistency",
  "compat-matrix.yml/smoke",
]);

function checkRunner(id: string, job: Mapping, grants: unknown) {
  const inputs = mapping(job.with ?? {});
  policyKeys(inputs);
  const reusable = Object.hasOwn(job, "uses");
  if (Object.hasOwn(reusable ? job : inputs, "runs-on")) return "misplaced runner";
  const runner = (reusable ? inputs : job)["runs-on"];
  if (runner === undefined || runner === "ubuntu-24.04" || runner === "ubuntu-latest") return;
  if (reusable ? id !== "ci.yml/harness-gates" : !selectableChecks.has(id))
    return "unreviewed runner";
  const hosted = reusable ? "ubuntu-latest" : "ubuntu-24.04";
  if (
    runner !==
    `\${{ github.event.repository.private == true && 'od-platform-checks' || '${hosted}' }}`
  )
    return "unreviewed runner condition";
  if (
    !permissions(grants, "") ||
    job.environment !== undefined ||
    job.secrets !== undefined ||
    !privilegedInputs("", job)
  )
    return "privileged check runner";
}

function checkJob(id: string, job: Mapping, events: string[], workflows: Map<string, Mapping>) {
  policyKeys(job);
  const pr = events.some((name) => ["pull_request", "merge_group"].includes(name));
  const guard = workflowGuards.get(id);
  if (guard && (typeof job.if !== "string" || job.if.replace(/\s+/g, " ") !== guard))
    return "unreviewed job condition";
  const untrusted = pr && id !== "ci.yml/attest-motion";
  const grants = Object.hasOwn(job, "permissions") ? job.permissions : {};
  const runnerFinding = checkRunner(id, job, grants);
  if (runnerFinding) return runnerFinding;
  if (!permissions(grants, id)) return "unexpected job permission";
  if (typeof job.secrets === "string") return "inherited secrets";
  if (!isDeepStrictEqual(job.environment, environments.get(id))) return "unexpected environment";
  if (events.includes("workflow_run") && id !== "contract-candidate.yml/candidate")
    return "unreviewed follow-up job";
  if (!privilegedInputs(id, job)) return "unreviewed credentials";
  if (
    untrusted &&
    (Object.values(mapping(grants)).includes("write") || job.environment || job.secrets)
  )
    return "privileged PR job";
  const target = calls.get(id);
  if (target) {
    const callee = workflows.get(target);
    if (
      job.uses !== "./.github/workflows/" + target ||
      !callee ||
      !eventNames(callee.on).includes("workflow_call") ||
      (id === observationCaller ? !isDeepStrictEqual(job.with, { observe: true }) : untrusted)
    )
      return "untrusted local call";
  } else if (Object.hasOwn(job, "uses")) {
    if (id !== "ci.yml/harness-gates" || job.uses !== harness)
      return "unreviewed reusable workflow";
  } else {
    if (!Array.isArray(job.steps) || !job.steps.length) return "missing steps";
    for (const step of job.steps) {
      const finding = checkStep(mapping(step), untrusted);
      if (finding) return finding;
    }
  }
}

export function checkWorkflows(files: Map<string, string>) {
  const workflows = new Map<string, Mapping>();
  const errors: string[] = [];
  if (!files.size) return ["no workflows"];
  for (const [name, text] of files) {
    try {
      workflows.set(name, decode(text));
    } catch {
      errors.push(name + ": invalid YAML");
    }
  }
  for (const [name, workflow] of workflows) {
    try {
      policyKeys(workflow);
      if (Object.hasOwn(workflow, "environment")) errors.push(name + ": workflow environment");
      if (!permissions(workflow.permissions, ""))
        errors.push(name + ": unexpected default permissions");
      const events = eventNames(workflow.on);
      if (!trustedEvents(name, events, workflow.on)) errors.push(name + ": unreviewed trigger");
      if (
        /\bsecrets\b|role-to-assume/i.test(
          JSON.stringify({ ...workflow, jobs: undefined, on: undefined }),
        )
      )
        errors.push(name + ": workflow credentials");
      const jobs = Object.entries(mapping(workflow.jobs));
      if (!jobs.length) throw new Error("Missing jobs");
      for (const [job, value] of jobs) {
        const id = name + "/" + job;
        const finding = checkJob(id, mapping(value), events, workflows);
        if (finding) errors.push(id + ": " + finding);
      }
    } catch {
      errors.push(name + ": invalid workflow structure");
    }
  }
  return errors;
}

if (import.meta.main) {
  const directory = ".github/workflows/";
  const files = readdirSync(directory).filter((name) => /\.ya?ml$/i.test(name));
  const violations = checkWorkflows(
    new Map(files.map((name) => [name, readFileSync(directory + name, "utf8")])),
  );
  for (const finding of violations) console.error(finding);
  if (violations.length) process.exitCode = 1;
}
