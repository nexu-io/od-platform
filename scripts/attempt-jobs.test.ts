import { expect, it } from "vitest";
import { attemptJobs } from "./attempt-jobs.ts";

const sha = "a".repeat(40);
const job = (id: number) => ({ id, run_id: 7, run_attempt: 2, head_sha: sha });
const first = { total_count: 101, jobs: Array.from({ length: 100 }, (_, i) => job(i + 1)) };
const last = { total_count: 101, jobs: [job(101)] };
it("merges all 101 jobs for an attempt", () => {
  expect(attemptJobs([first, last], 7, 2, sha)).toEqual({
    total_count: 101,
    jobs: [...first.jobs, job(101)],
  });
});
it.each([
  { pages: [] },
  { pages: [first] },
  { pages: [first, { ...last, total_count: 102 }] },
  ...[
    job(1),
    job(0),
    { ...job(101), run_id: 9 },
    { ...job(101), run_attempt: 1 },
    { ...job(101), head_sha: "b".repeat(40) },
  ].map((item) => ({ pages: [first, { ...last, jobs: [item] }] })),
])("rejects incomplete or mixed attempt evidence %#", ({ pages }) => {
  expect(() => attemptJobs(pages, 7, 2, sha)).toThrow(/job/i);
});
