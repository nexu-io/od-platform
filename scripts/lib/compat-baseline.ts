import { isDeepStrictEqual } from "node:util";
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
  requirePolicy(Array.isArray(observer.steps), "observer steps");
  const steps = observer.steps.map(object);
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
      smoke.if === "${{ !cancelled() && needs.consumer-compat.outputs.scope != 'minimal' }}" &&
      smoke.uses === "./.github/workflows/compat-matrix.yml" &&
      object(smoke.with).observe === true,
    "full scope",
  );
  const legacy = object(legacyInput);
  const events = object(legacy.on);
  const pull = object(events.pull_request);
  const filters = pull.paths;
  const observe = object(object(object(events.workflow_call).inputs).observe);
  requirePolicy(
    Object.keys(pull).length === 1 &&
      observe.type === "boolean" &&
      observe.default === false &&
      events.workflow_dispatch === null &&
      Array.isArray(filters) &&
      !filters.some((filter) => typeof filter !== "string" || filter.startsWith("!")) &&
      [
        "apps/gateway/**",
        "apps/shell/**",
        "registry/**",
        "scripts/releases/**",
        "compose/**",
        "packages/contracts/**",
        "packages/shell-sdk/**",
        "scripts/compose-motion*",
        "scripts/fetch-motion-ci.sh",
        "e2e/motion-smoke/**",
        ".github/workflows/compat-matrix.yml",
      ].every((filter) => filters.includes(filter)),
    "legacy triggers",
  );
  const job = object(object(legacy.jobs).smoke);
  const matrix = object(object(job.strategy).matrix);
  requirePolicy(
    !("if" in job) &&
      job["continue-on-error"] === "${{ inputs.observe == true }}" &&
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
