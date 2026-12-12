import { isRecord } from "../../registry/motion-delivery.ts";
import { assertIndex } from "./contract-index.ts";
import { receiptTimestamp } from "./candidate-receipt.ts";

const repo = "nexu-io/od-platform";

function record(value: unknown, label: string) {
  if (!isRecord(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function records(value: unknown, label: string) {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label}`);
  return value.map((item) => record(item, label));
}

function numericId(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("Invalid provider ID");
  return value;
}

function fields(actual: Record<string, unknown>, expected: Record<string, unknown>, label: string) {
  for (const [key, value] of Object.entries(expected))
    assertIndex(value, actual[key], `${label} → ${key}`);
}

function requiredChecks(rules: unknown) {
  const required = new Map<string, number>();
  for (const rule of records(rules, "active rules")) {
    if (rule.type !== "required_status_checks") continue;
    if (!(
      (rule.ruleset_source_type === "Repository" && rule.ruleset_source === repo) ||
      (rule.ruleset_source_type === "Organization" && rule.ruleset_source === "nexu-io")
    ))
      throw new Error("Required check rule is from an unexpected source");
    const parameters = record(rule.parameters, "required check rule parameters");
    for (const check of records(parameters.required_status_checks, "required checks")) {
      if (typeof check.context !== "string" || !check.context)
        throw new Error("Missing required check context");
      const app = numericId(check.integration_id);
      if (required.has(check.context)) assertIndex(app, required.get(check.context), check.context);
      required.set(check.context, app);
    }
  }
  if (!required.has("harness-gates / harness-gates"))
    throw new Error("Required harness check is missing from active policy");
  return required;
}

function verifiedCheckIds(
  commit: string,
  run: Record<string, unknown>,
  expectedRun: number,
  expectedAttempt: number,
  jobPage: unknown,
  checks: unknown,
  rules: unknown,
) {
  fields(
    run,
    {
      event: "push",
      head_branch: "main",
      head_sha: commit,
      status: "completed",
      conclusion: "success",
      path: ".github/workflows/ci.yml",
    },
    "main CI run",
  );
  for (const key of ["repository", "head_repository"])
    fields(record(run[key], key), { full_name: repo }, key);
  const runId = numericId(run.id);
  const attempt = numericId(run.run_attempt);
  assertIndex(expectedRun, runId, "main CI run ID");
  assertIndex(expectedAttempt, attempt, "main CI attempt");
  // No retry controller key is enrolled for candidate issuance. Never accept a
  // caller-provided classification or a green second attempt without that trust root.
  if (attempt !== 1) throw new Error("Main CI retry lacks controller authorization");
  const suite = numericId(run.check_suite_id);
  const page = record(jobPage, "CI jobs");
  const jobs = records(page.jobs, "CI jobs");
  assertIndex(jobs.length, page.total_count, "CI jobs pagination");
  const actualChecks = records(checks, "check runs");
  return [...requiredChecks(rules)]
    .map(([name, app]) => {
      const matches = jobs.filter((job) => job.name === name);
      if (matches.length !== 1) throw new Error(`Expected one CI job for required check ${name}`);
      const job = matches[0]!;
      const id = numericId(job.id);
      const result = actualChecks.filter((check) => check.id === id);
      if (result.length !== 1) throw new Error(`Missing verified check run ${name}`);
      fields(
        job,
        {
          run_id: runId,
          run_attempt: attempt,
          head_sha: commit,
          status: "completed",
          conclusion: "success",
        },
        name,
      );
      fields(
        result[0]!,
        { name, head_sha: commit, status: "completed", conclusion: "success" },
        name,
      );
      fields(record(result[0]!.app, "check app"), { id: app }, name);
      fields(record(result[0]!.check_suite, "check suite"), { id: suite }, name);
      return id;
    })
    .toSorted((a, b) => a - b);
}

function mergedPull(commit: string, pulls: unknown) {
  const matches = records(pulls, "commit pull requests").filter((pr) => {
    const base = record(pr.base, "PR base");
    return (
      pr.merge_commit_sha === commit &&
      base.ref === "main" &&
      record(base.repo, "base repo").full_name === repo &&
      pr.state === "closed" &&
      typeof pr.merged_at === "string"
    );
  });
  if (matches.length !== 1) throw new Error("Expected one merged main PR");
  return matches[0]!;
}

export function candidateCiMetadata(
  commit: string,
  expectedRun: number,
  expectedAttempt: number,
  input: Record<string, unknown>,
) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Expected full candidate commit SHA");
  const run = record(input.run, "main CI run");
  const pr = mergedPull(commit, input.pulls);
  receiptTimestamp(pr.merged_at);
  return {
    mergedPr: numericId(pr.number),
    mergeAt: String(pr.merged_at),
    requiredCheckRunIds: verifiedCheckIds(
      commit,
      run,
      numericId(expectedRun),
      numericId(expectedAttempt),
      input.jobs,
      input.checks,
      input.rules,
    ),
  };
}
