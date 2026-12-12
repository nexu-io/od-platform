import { readFileSync, readdirSync } from "node:fs";
import { parseDocument } from "yaml";

const attest = ["id-token", "attestations"];
const publish = [...attest, "packages"];
const index = ["contents"];
const oidc = ["id-token"];
const writes = new Map<string, string[]>([
  ["ci.yml/attest-motion", attest],
  ["archive-contract-index.yml/archive", index],
  ["archive-gateway-assets.yml/archive", oidc],
  ["gateway-release.yml/publish", publish],
  ["gateway-release.yml/archive", oidc],
  ["gateway-release.yml/register", oidc],
  ["pr-preview-build.yml/build", attest],
  ["pr-preview-revoke.yml/revoke", oidc],
  ["revoke-preview-record.yml/revoke", oidc],
  ["publish-design-test-artifacts.yml/publish", attest],
  ["publish-design-test.yml/attest-build", attest],
  ["publish-design-test.yml/publish", attest],
  ["publish-gateway-image.yml/release", publish],
  ["publish-gateway-image.yml/archive-bootstrap", oidc],
  ["publish-staging-release.yml/publish", publish],
  ["release-dev-runtime.yml/archive-index", index],
  ["release-dev-runtime.yml/publish", oidc],
  ["release.yml/archive-index", index],
  ["release.yml/publish", oidc],
]);
const reads = new Map<string, string[]>([
  ["contract-candidate.yml/candidate", ["actions", "checks", "pull-requests"]],
  ["pr-preview-build.yml/build", ["actions", "pull-requests"]],
  ["pr-preview-revoke.yml/revoke", ["pull-requests"]],
  ["revoke-preview-record.yml/revoke", ["pull-requests"]],
  ["publish-gateway-image.yml/register-bootstrap", ["attestations"]],
  ["gateway-release.yml/register", ["attestations"]],
  ["gateway-release.yml/register-fixed-test", ["attestations"]],
]);
const environments = new Map([
  ["release.yml/publish", "npm"],
  ["release-dev-runtime.yml/publish", "npm"],
  ["gateway-release.yml/register", "orbit-test"],
  ["gateway-release.yml/register-fixed-test", "orbit-test"],
  ["publish-gateway-image.yml/register-bootstrap", "orbit-test"],
  ["publish-staging-release.yml/publish", "od-staging-publish"],
  ["publish-design-test-artifacts.yml/publish", "orbit-test-design"],
]);
const calls = new Map([
  ["release.yml/archive-index", "archive-contract-index.yml"],
  ["release-dev-runtime.yml/archive-index", "archive-contract-index.yml"],
  ["gateway-release.yml/archive", "archive-gateway-assets.yml"],
  ["publish-gateway-image.yml/archive-bootstrap", "archive-gateway-assets.yml"],
  ["publish-gateway-image.yml/release", "gateway-release.yml"],
  ["publish-design-test.yml/publish", "publish-design-test-artifacts.yml"],
  ["pr-preview-revoke.yml/revoke", "revoke-preview-record.yml"],
]);
const harness =
  "nexu-io/od-harness/.github/workflows/gates.yml@d0da7a9e31faa92af764f3f7b73ea4dd1518e02f";
const pins = new Set([
  "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8",
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
  "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
  "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
  "aws-actions/configure-aws-credentials@dc15517bef6b1d2dbba9c6871a971c61ecfbc08e",
  "pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115",
]);
const repository = "github.repository == 'nexu-io/od-platform'";
const main = "github.ref == 'refs/heads/main'";
const pushOnly = "github.event_name == 'push' && " + main + " && " + repository;
const gatewayGuard =
  "github.repository == 'nexu-io/od-platform' && github.ref == 'refs/heads/main' && (github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && !inputs.bootstrap_fixed_test))";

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
  const eventsByWorkflow = new Map([
    ["ci.yml", ["push", "pull_request", "merge_group"]],
    ["contract-candidate.yml", ["workflow_run"]],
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

const archive = (tag: string, file: string) =>
  "(startsWith(github.ref, 'refs/tags/" +
  tag +
  "') && github.workflow_ref == format('nexu-io/od-platform/.github/workflows/" +
  file +
  ".yml@{0}', github.ref))";

function boundJob(id: string, condition: unknown, events: string[]) {
  if (typeof condition !== "string") return false;
  const expression = condition
    .trim()
    .replace(/^\$\{\{|\}\}$/g, "")
    .trim();
  const terms = expression.split(/\s*&&\s*/);
  if (!terms.includes(repository)) return false;
  if (id === "archive-contract-index.yml/archive") {
    return (
      expression.replace(/\s+/g, " ") ===
      repository +
        " && github.event_name == 'push' && (" +
        archive("v", "release") +
        " || " +
        archive("dev-runtime-v", "release-dev-runtime") +
        ")"
    );
  }
  if (id.startsWith("release.yml/") || id.startsWith("release-dev-runtime.yml/"))
    return expression === repository;
  if (!terms.includes(main)) return false;
  if (expression.replace(/'[^']*'/g, "").includes("'")) return false;
  if (events.includes("workflow_call")) {
    const caller = id.startsWith("revoke-preview-record.yml/")
      ? "pr-preview-revoke.yml"
      : id.startsWith("publish-design-test-artifacts.yml/")
        ? "publish-design-test.yml"
        : "publish-gateway-image.yml";
    if (
      !terms.includes(
        "github.workflow_ref == 'nexu-io/od-platform/.github/workflows/" +
          caller +
          "@refs/heads/main'",
      )
    )
      return false;
  }
  return !expression
    .replace(
      /\(github.event_name == '(?:schedule|push)' \|\| github.event_name == 'workflow_dispatch'\)/g,
      "",
    )
    .includes("||");
}

function checkJob(id: string, job: Mapping, events: string[], workflows: Map<string, Mapping>) {
  policyKeys(job);
  const pr = events.some((name) => ["pull_request", "merge_group"].includes(name));
  const untrusted = pr && !(id === "ci.yml/attest-motion" && job.if === pushOnly);
  const grants = Object.hasOwn(job, "permissions") ? job.permissions : {};
  if (!permissions(grants, id)) return "unexpected job permission";
  if (typeof job.secrets === "string") return "inherited secrets";
  if (job.environment !== environments.get(id)) return "unexpected environment";
  if (id === "ci.yml/attest-motion" && job.if !== pushOnly) return "attestation event guard";
  if (id === "publish-gateway-image.yml/release" && job.if !== gatewayGuard)
    return "gateway ref guard";
  if (
    untrusted &&
    (Object.values(mapping(grants)).includes("write") ||
      job.environment ||
      job.secrets ||
      /\bsecrets\b|role-to-assume/i.test(JSON.stringify(job)))
  )
    return "privileged PR job";
  if (
    id !== "publish-gateway-image.yml/release" &&
    (writes.has(id) || job.environment) &&
    !boundJob(id, job.if, events)
  )
    return "missing privileged job guard";
  const target = calls.get(id);
  if (target) {
    const callee = workflows.get(target);
    if (
      job.uses !== "./.github/workflows/" + target ||
      !callee ||
      !eventNames(callee.on).includes("workflow_call") ||
      untrusted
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
      if (!permissions(workflow.permissions, ""))
        errors.push(name + ": unexpected default permissions");
      const events = eventNames(workflow.on);
      if (!trustedEvents(name, events, workflow.on)) errors.push(name + ": unreviewed trigger");
      if (
        events.some((event) => ["pull_request", "merge_group"].includes(event)) &&
        /\bsecrets\b/i.test(JSON.stringify({ ...workflow, jobs: undefined }))
      )
        errors.push(name + ": PR environment secrets");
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
