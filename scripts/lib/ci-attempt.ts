import { verify, type KeyObject } from "node:crypto";

interface Identity {
  repo: string;
  workflowSha: string;
  event: "pull_request" | "merge_group" | "push";
  base: string;
  head: string;
  inputSha256: string;
}
interface Observation {
  identity: Identity;
  runId: number;
  attempt: number;
  jobs: {
    row: string;
    jobId: number;
    outcome: "success" | "failure" | "cancelled" | "skipped";
    cause?: "capacity" | "network" | "assertion" | "timeout";
    evidenceSha256?: string;
  }[];
}

function validId(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function identityKey(id: Identity) {
  return JSON.stringify([id.repo, id.workflowSha, id.event, id.base, id.head, id.inputSha256]);
}

// Only a trusted controller supplies policy, provider history and the Ed25519 public key.
// Bind the entire first round, including successes, job IDs and classified provider evidence.
export function retryPayload(first: Observation) {
  return Buffer.from(
    JSON.stringify([
      "od-platform/ci-retry/v1",
      identityKey(first.identity),
      first.runId,
      first.attempt,
      first.jobs.map((job) => [job.row, job.jobId, job.outcome, job.cause, job.evidenceSha256]),
    ]),
  );
}

export function judgeAttempts(
  policy: { identity: Identity; rows: string[]; readOnly: boolean },
  history: Observation[],
  approval?: { controller: KeyObject; signature: Buffer },
) {
  const first = history[0];
  const id = policy.identity;
  const expected = new Set(policy.rows);
  if (
    !first ||
    history.length > 2 ||
    !expected.size ||
    expected.size !== policy.rows.length ||
    !policy.rows.every((row) => row.trim()) ||
    !id.repo ||
    !["pull_request", "merge_group", "push"].includes(id.event) ||
    ![id.workflowSha, id.base, id.head].every(
      (sha) => /^[a-f0-9]{40}$/.test(sha) && !/^0+$/.test(sha),
    ) ||
    !/^[a-f0-9]{64}$/.test(id.inputSha256)
  )
    return "indeterminate";
  const seen = new Set<number>();
  for (const [index, round] of history.entries()) {
    if (
      identityKey(round.identity) !== identityKey(id) ||
      !validId(round.runId) ||
      first.runId !== round.runId ||
      round.attempt !== index + 1
    )
      return "fail";
    const rows = new Set(expected);
    for (const job of round.jobs) {
      if (!rows.delete(job.row) || !validId(job.jobId) || seen.has(job.jobId)) return "fail";
      seen.add(job.jobId);
      if (!["success", "failure"].includes(job.outcome)) return "indeterminate";
    }
    if (rows.size) return "indeterminate";
  }
  const failures = first.jobs.filter((job) => job.outcome === "failure");
  if (history.length === 1) return failures.length ? "fail" : "pass";
  if (
    !policy.readOnly ||
    !failures.length ||
    !failures.every(
      (job) =>
        (job.cause === "capacity" || job.cause === "network") &&
        /^[a-f0-9]{64}$/.test(job.evidenceSha256 ?? ""),
    )
  )
    return "fail";
  if (!approval) return "indeterminate";
  if (
    approval.controller.type !== "public" ||
    approval.controller.asymmetricKeyType !== "ed25519" ||
    !verify(null, retryPayload(first), approval.controller, approval.signature)
  )
    return "fail";
  return history[1]!.jobs.every((job) => job.outcome === "success") ? "pass" : "fail";
}
