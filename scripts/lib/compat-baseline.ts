import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { isRecord } from "../../registry/motion-delivery.ts";

function requirePolicy(ok: unknown, label: string): asserts ok {
  if (!ok) throw new Error("FF-11: invalid compatibility " + label);
}
function object(value: unknown) {
  requirePolicy(isRecord(value), "configuration");
  return value;
}
function commit(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
}
function scopeSteps(job: Record<string, unknown>) {
  requirePolicy(Array.isArray(job.steps), "scope steps");
  const steps = job.steps.map(object);
  const required = steps.filter((step) => !("if" in step) && !("continue-on-error" in step));
  requirePolicy(
    required.some(
      (step) =>
        typeof step.uses === "string" &&
        /^actions\/checkout@[0-9a-f]{40}$/.test(step.uses) &&
        object(step.with)["fetch-depth"] === 0 &&
        object(step.with)["persist-credentials"] === false,
    ),
    "history",
  );
  return required;
}
export function checkCompatibility(
  ciInput: unknown,
  legacyInput: unknown,
  pinsInput: unknown,
  currentInput: unknown,
) {
  const ci = object(ciInput);
  requirePolicy(
    isDeepStrictEqual(ci.on, {
      pull_request: null,
      push: { branches: ["main"] },
      merge_group: null,
    }),
    "CI events",
  );
  const jobs = object(ci.jobs);
  const observer = object(jobs["consumer-compat"]);
  const smoke = object(jobs["consumer-smoke"]);
  requirePolicy(
    !("if" in observer) &&
      !("needs" in observer) &&
      observer["continue-on-error"] === true &&
      object(observer.outputs).scope === "${{ steps.plan.outputs.scope }}",
    "observer",
  );
  const required = scopeSteps(observer);
  for (const command of [
    "bash scripts/compat-scope.sh",
    "pnpm install --frozen-lockfile",
    "pnpm --filter @opendesignai/contracts --filter @opendesignai/shell-sdk build",
    "pnpm test packages/contracts/src/negotiate.test.ts",
    "pnpm contract:pack",
  ])
    requirePolicy(
      required.some(
        (step) => step.run === command && (!command.startsWith("bash") || step.id === "plan"),
      ),
      command,
    );
  requirePolicy(
    smoke.needs === "consumer-compat" &&
      smoke.if ===
        "${{ !cancelled() && github.event_name != 'pull_request' && needs.consumer-compat.outputs.scope != 'minimal' }}" &&
      smoke.uses === "./.github/workflows/compat-matrix.yml" &&
      object(smoke.with).observe === true,
    "full scope",
  );
  const legacy = object(legacyInput);
  const events = object(legacy.on);
  const observe = object(object(object(events.workflow_call).inputs).observe);
  requirePolicy(
    events.pull_request === null &&
      observe.type === "boolean" &&
      observe.default === false &&
      events.workflow_dispatch === null,
    "matrix triggers",
  );
  const matrixJobs = object(legacy.jobs);
  const planner = object(matrixJobs["pr-scope"]);
  const filters = [
    "apps/shell/**",
    "apps/gateway/**",
    "registry/**",
    "scripts/releases/**",
    "packages/contracts/**",
    "packages/shell-sdk/**",
    "compose/**",
    "scripts/compose-motion*",
    "scripts/fetch-motion-ci.sh",
    "e2e/motion-smoke/**",
    ".github/workflows/compat-matrix.yml",
  ];
  const plan = scopeSteps(planner).find((step) => step.id === "plan");
  const patterns = object(plan?.env).BLOCKING_PATHS;
  requirePolicy(
    planner.if === "github.event_name == 'pull_request'" &&
      !("needs" in planner) &&
      object(planner.outputs).scope === "${{ steps.plan.outputs.scope }}" &&
      plan?.run === "bash scripts/compat-scope.sh" &&
      typeof patterns === "string" &&
      isDeepStrictEqual(parse(patterns), filters),
    "blocking PR paths",
  );
  const job = object(matrixJobs.smoke);
  const matrix = object(object(job.strategy).matrix);
  requirePolicy(
    job.needs === "pr-scope" &&
      job.if === "${{ !cancelled() && needs.pr-scope.outputs.scope != 'minimal' }}" &&
      job["continue-on-error"] ===
        "${{ inputs.observe == true || needs.pr-scope.outputs.scope == 'full' }}" &&
      object(job.strategy)["fail-fast"] === false &&
      isDeepStrictEqual(matrix, {
        include: [
          { scenario: "old-motion-new-shell", previousMotion: true },
          { scenario: "new-motion-old-shell", previousShell: true },
          { scenario: "motion-missing-capability", requiredCapability: "projects@2" },
        ],
      }),
    "smoke matrix",
  );
  const pins = object(pinsInput);
  const current = object(currentInput);
  requirePolicy(
    current.repo === "nexu-io/openmotion" &&
      [current.commit, pins.previousShellCommit, pins.previousMotionCommit].every(commit),
    "immutable pins",
  );
}
