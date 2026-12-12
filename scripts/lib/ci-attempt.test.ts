import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { judgeAttempts, retryPayload } from "./ci-attempt.ts";

const identity = {
  repo: "nexu-io/od-platform",
  workflowSha: "a".repeat(40),
  event: "push" as const,
  base: "b".repeat(40),
  head: "c".repeat(40),
  inputSha256: "d".repeat(64),
};
const policy = { identity, rows: ["lint", "test"], readOnly: true };
const success = { row: "lint", jobId: 1, outcome: "success" as const };
const failure = {
  row: "test",
  jobId: 2,
  outcome: "failure" as const,
  cause: "capacity" as const,
  evidenceSha256: "e".repeat(64),
};
const first = { identity, runId: 3, attempt: 1, jobs: [success, failure] };
const second = {
  ...first,
  attempt: 2,
  jobs: [
    { ...success, jobId: 4 },
    { ...success, row: "test", jobId: 5 },
  ],
};
const keys = generateKeyPairSync("ed25519");
const approval = {
  controller: keys.publicKey,
  signature: sign(null, retryPayload(first), keys.privateKey),
};

it("keeps first failure separate from an approved full recovery", () => {
  expect(judgeAttempts(policy, [first])).toBe("fail");
  expect(judgeAttempts(policy, [{ ...second, attempt: 1 }])).toBe("pass");
  expect(judgeAttempts(policy, [first, second])).toBe("indeterminate");
  expect(judgeAttempts(policy, [first, second], approval)).toBe("pass");
  expect(judgeAttempts({ ...policy, readOnly: false }, [first, second], approval)).toBe("fail");
});
it("binds the controller decision to every failed row and its cause", () => {
  for (const cause of ["network", "timeout", "assertion"] as const) {
    const changed = { ...first, jobs: [success, { ...failure, cause }] };
    expect(judgeAttempts(policy, [changed, second], approval)).toBe("fail");
  }
  const changed = { ...first, jobs: [{ ...failure, row: "lint", jobId: 1 }, failure] };
  expect(judgeAttempts(policy, [changed, second], approval)).toBe("fail");
});
it.each(
  [
    [first, { ...second, runId: 8 }],
    [first, second, { ...second, attempt: 3 }],
    [first, { ...second, jobs: [success] }],
    [first, { ...second, jobs: [second.jobs[1]!] }],
    [first, { ...second, identity: { ...identity, head: "e".repeat(40) } }],
    [first, { ...second, jobs: [...second.jobs, success] }],
    [second],
    [first, { ...second, jobs: [second.jobs[0]!, { ...failure, jobId: 7 }] }],
    [
      first,
      {
        ...second,
        jobs: [second.jobs[0]!, { ...failure, jobId: 7, outcome: "cancelled" as const }],
      },
    ],
  ].map((history) => ({ history })),
)("blocks mismatched, missing or exhausted evidence %#", ({ history }) => {
  expect(judgeAttempts(policy, history, approval)).not.toBe("pass");
});
