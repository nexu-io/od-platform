import { readFileSync } from "node:fs";
import { isRecord } from "../registry/motion-delivery.ts";

// gh api --paginate --slurp follows the provider's Link headers. Never use a partial
// result or let overlaps disguise a missing job, even outside the required subset.
export function attemptJobs(pages: unknown, run: number, attempt: number, sha: string) {
  if (!Array.isArray(pages) || !pages.length) throw new Error("Missing job pages");
  const total = pages[0]?.total_count;
  if (!Number.isSafeInteger(total) || total < 1) throw new Error("Invalid job count");
  const ids = new Set<number>();
  const jobs = pages.flatMap((page: unknown) => {
    if (
      !isRecord(page) ||
      page.total_count !== total ||
      !Array.isArray(page.jobs) ||
      !page.jobs.length
    )
      throw new Error("Incomplete or unstable job pages");
    return page.jobs.map((job: unknown) => {
      if (
        !isRecord(job) ||
        typeof job.id !== "number" ||
        !Number.isSafeInteger(job.id) ||
        job.id < 1 ||
        ids.has(job.id) ||
        job.run_id !== run ||
        job.run_attempt !== attempt ||
        job.head_sha !== sha
      )
        throw new Error("Duplicate or invalid attempt job");
      ids.add(job.id);
      return job;
    });
  });
  if (ids.size !== total) throw new Error("Incomplete job pagination");
  return { total_count: total, jobs };
}

if (import.meta.main) {
  const [run, attempt, sha] = process.argv.slice(2);
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error("Expected full SHA");
  console.log(
    JSON.stringify(
      attemptJobs(JSON.parse(readFileSync(0, "utf8")), Number(run), Number(attempt), sha),
    ),
  );
}
