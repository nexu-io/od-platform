import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { evaluateCutover } from "./lib/cutover-stop.ts";
import { tempDirectory } from "./lib/temp-directory.ts";

type Arm = {
  image: string;
  observations: { at: number; latencyMs: number; outcome: string }[];
};
type Probe = {
  mode: string;
  method: string;
  path: string;
  from: number;
  through: number;
  cohorts: { legacy: Arm; gateway: Arm };
};

const [path, ...extra] = process.argv.slice(2);
assert(path && !extra.length, "Usage: node scripts/replay-cutover-controls.ts <probe.json>");
const bytes = readFileSync(path);
const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
const probe: Probe = JSON.parse(bytes.toString());
assert(probe.mode === "synthetic-test-probes" && probe.method === "GET" && probe.path === "/");

const through = probe.through;
const start = through - 600_000;
function series(side: keyof Probe["cohorts"], measured: boolean) {
  const { image, observations } = probe.cohorts[side];
  assert(observations.length > 0);
  return {
    cohort: "fixed-test/direct-pod/GET/root",
    release: image.split("@").at(-1),
    capture: side + "-" + sourceSha256,
    from: measured ? probe.from : start,
    through,
    complete: true,
    samples: measured
      ? observations.map(({ at, latencyMs, outcome }): [number, number, string] => [
          at,
          latencyMs,
          outcome,
        ])
      : Array.from({ length: 2000 }, (_, i): [number, number, string] => [
          start + i * 300,
          100 + (i % 10),
          "ok",
        ]),
  };
}

const controls = [
  ["measured-small-sample", "HOLD", "INSUFFICIENT_STAGE_COVERAGE_OR_SAMPLES", [[], []]],
  ["replay-no-breach", "GO", "WITHIN_LIMITS", [[], []]],
  ["replay-one-window-p99", "HOLD", "ONE_WINDOW_BREACH", [["p99"], []]],
  ["replay-two-window-p99", "STOP", "SUSTAINED_BREACH", [["p99"], ["p99"]]],
  [
    "replay-5xx",
    "STOP",
    "SUSTAINED_BREACH",
    [
      ["5xx", "error"],
      ["5xx", "error"],
    ],
  ],
  ["replay-transport-error", "STOP", "SUSTAINED_BREACH", [["error"], ["error"]]],
] as const;

using temporary = tempDirectory("od-cutover-controls-");
const input = join(temporary.path, "input.json");
const cases = controls.map(([name, expected, reason, breaches]) => {
  const measured = name === "measured-small-sample";
  const legacy = series("legacy", measured);
  const gateway = series("gateway", measured);
  for (const [i, sample] of gateway.samples.entries()) {
    if (name === "replay-two-window-p99" || (name === "replay-one-window-p99" && i < 1000))
      sample[1] *= 1.5;
    if (i % 1000 < 20) {
      if (name === "replay-5xx") sample[2] = "5xx";
      if (name === "replay-transport-error") sample[2] = "error";
    }
  }
  const data = { mode: "synthetic", asOf: through, stageStartedAt: legacy.from, legacy, gateway };
  writeFileSync(input, JSON.stringify(data));
  const run = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "check-cutover-stop.ts"), "--replay-synthetic", input],
    { encoding: "utf8" },
  );
  if (run.error) throw run.error;
  assert(
    run.stdout.trim(),
    `${name} produced no report: ${run.stderr || run.signal || run.status}`,
  );
  const report: ReturnType<typeof evaluateCutover> = JSON.parse(run.stdout);
  assert.equal(report.verdict, expected, name);
  assert.equal(run.status, { GO: 0, HOLD: 1, STOP: 2 }[expected], name);
  assert.equal(report.reason, reason, name);
  assert(report.windows);
  assert.deepEqual(
    report.windows.map((window) => window.breaches),
    breaches,
    name,
  );
  if (name === "replay-no-breach") {
    for (const window of report.windows) {
      assert.equal(window.p99Ratio, 1);
      assert.equal(window.serverErrorDelta, 0);
      assert.equal(window.errorDelta, 0);
    }
  }
  return { case: name, exit: run.status, verdict: report.verdict, reason, windows: report.windows };
});
process.stdout.write(JSON.stringify({ mode: "synthetic", sourceSha256, cases }, null, 2) + "\n");
