import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { tempDirectory } from "./temp-directory.ts";

it.each([
  ["original", 850.964458, 913.016334],
  ["skewed", 714.160916, 992.675167],
] as const)("isolates synthetic controls from the %s short-window p99s", (_seed, before, after) => {
  using temporary = tempDirectory("od-cutover-seeds-");
  const path = join(temporary.path, "probe.json");
  const from = 570_000;
  const arm = (image: string, peak: number) => ({
    image,
    observations: Array.from({ length: 12 }, (_, i) => ({
      at: from + i * 2000,
      latencyMs: i === 0 ? peak : 600,
      outcome: "ok",
    })),
  });
  writeFileSync(
    path,
    JSON.stringify({
      mode: "synthetic-test-probes",
      method: "GET",
      path: "/",
      from,
      through: 600_000,
      cohorts: { legacy: arm("legacy", before), gateway: arm("gateway", after) },
    }),
  );
  const summary = JSON.parse(
    execFileSync(process.execPath, [resolve("scripts/replay-cutover-controls.ts"), path], {
      cwd: temporary.path,
      encoding: "utf8",
    }),
  );
  const clean = { p99Ratio: 1, breaches: [] };
  const slow = { p99Ratio: 1.5, breaches: ["p99"] };
  const unavailable = { p99Ratio: 1, breaches: ["5xx", "error"] };
  const transport = { p99Ratio: 1, breaches: ["error"] };
  expect(summary).toMatchObject({
    mode: "synthetic",
    cases: [
      {
        exit: 1,
        verdict: "HOLD",
        windows: [
          { before: { count: 0 }, after: { count: 0 } },
          { before: { count: 12, p99Ms: before }, after: { count: 12, p99Ms: after } },
        ],
      },
      { exit: 0, verdict: "GO", windows: [clean, clean] },
      { exit: 1, verdict: "HOLD", windows: [slow, clean] },
      { exit: 2, verdict: "STOP", windows: [slow, slow] },
      { exit: 2, verdict: "STOP", windows: [unavailable, unavailable] },
      { exit: 2, verdict: "STOP", windows: [transport, transport] },
    ],
  });
});
