import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateCutover } from "./cutover-stop.ts";

const end = 600_000;
function fixture() {
  const samples = Array.from({ length: 2000 }, (_, index): [number, number, string] => [
    index * 300,
    100,
    "ok",
  ]);
  const legacy = {
    cohort: "motion/document/GET/us/test",
    release: "legacy",
    capture: "baseline",
    from: 0,
    through: end,
    complete: true,
    samples,
  };
  return {
    asOf: end,
    stageStartedAt: 0,
    mode: "observed",
    legacy,
    gateway: { ...structuredClone(legacy), release: "platform", capture: "candidate" },
  };
}

const evaluate = (input: unknown, now = end) => evaluateCutover(input, now);

describe("cutover stop gate", () => {
  it("passes two complete matched windows and reports nearest-rank p99", () => {
    const input = fixture();
    input.gateway.samples[999]![1] = 400;
    expect(evaluate(input)).toMatchObject({
      verdict: "GO",
      windows: [{ after: { count: 1000, p99Ms: 100 } }, { after: { count: 1000 } }],
    });
  });

  it("holds one breach and stops sustained p99 regression at the boundary", () => {
    const input = fixture();
    for (const sample of input.gateway.samples.slice(0, 11)) sample[1] = 120;
    expect(evaluate(input)).toMatchObject({ verdict: "HOLD", reason: "ONE_WINDOW_BREACH" });
    for (const sample of input.gateway.samples.slice(1000, 1011)) sample[1] = 120;
    expect(evaluate(input)).toMatchObject({
      verdict: "STOP",
      windows: [{ breaches: ["p99"] }, { breaches: ["p99"] }],
    });
  });

  it.each(["5xx", "error"])("stops sustained %s rate regression", (outcome) => {
    const input = fixture();
    for (const sample of input.gateway.samples.filter((_, i) => i % 1000 < 10)) sample[2] = outcome;
    expect(evaluate(input)).toMatchObject({ verdict: "STOP" });
  });

  it("holds for missing coverage, samples, or time since the stage changed", () => {
    const input = fixture();
    expect(evaluate({ ...input, stageStartedAt: 1 }).verdict).toBe("HOLD");
    expect(evaluate({ ...input, asOf: end + 1 }).verdict).toBe("HOLD");
    input.legacy.complete = false;
    expect(evaluate(input).verdict).toBe("HOLD");
    input.legacy.complete = true;
    input.legacy.samples.pop();
    expect(evaluate(input).verdict).toBe("HOLD");
  });

  it("moves both windows with asOf and excludes the right endpoint", () => {
    const input = fixture();
    for (const series of [input.legacy, input.gateway]) {
      series.through = end + 600;
      series.samples.push([end, 100, "ok"], [end + 300, 500, "error"]);
    }
    expect(evaluate({ ...input, asOf: end + 300 }, end + 300)).toMatchObject({
      verdict: "GO",
      windows: [{ start: 300, before: { count: 1000 } }, { before: { count: 1000, errors: 0 } }],
    });
  });

  it("holds on stale or future observed evidence", () => {
    const input = { ...fixture(), mode: "observed" };
    expect(evaluate(input, end + 120_000).verdict).toBe("GO");
    expect(evaluate(input, end + 120_001)).toMatchObject({
      verdict: "HOLD",
      reason: "STALE_OR_FUTURE_WINDOW",
    });
    expect(evaluate(input, end - 1).verdict).toBe("HOLD");
  });

  it("separates the live CLI from explicitly enabled synthetic replay", () => {
    const dir = mkdtempSync(join(tmpdir(), "od-cutover-test-"));
    try {
      const path = join(dir, "evidence.json");
      writeFileSync(path, JSON.stringify({ ...fixture(), mode: "synthetic" }));
      const run = (flag: string) =>
        spawnSync(process.execPath, ["scripts/check-cutover-stop.ts", flag, path], {
          encoding: "utf8",
        });
      const live = run("--evaluate");
      expect(live.status).toBe(1);
      expect(JSON.parse(live.stdout)).toMatchObject({
        verdict: "HOLD",
        reason: "INPUT_MODE_MISMATCH",
      });
      const replay = run("--replay-synthetic");
      expect(replay.status).toBe(0);
      expect(JSON.parse(replay.stdout)).toMatchObject({ verdict: "GO", mode: "synthetic" });
      writeFileSync(path, JSON.stringify(fixture()));
      expect(run("--replay-synthetic").status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops p99 regression at the decimal boundary", () => {
    const input = fixture();
    for (const sample of input.legacy.samples) sample[1] = 6.7;
    for (const sample of input.gateway.samples) sample[1] = 8.04;
    expect(evaluate(input).verdict).toBe("STOP");
  });

  it("holds on missing input, mismatched cohorts, shared capture, and invalid samples", () => {
    const input = fixture();
    expect(evaluate(undefined).verdict).toBe("HOLD");
    expect(evaluate({ ...input, gateway: input.legacy }).verdict).toBe("HOLD");
    expect(evaluate({ ...input, gateway: { ...input.gateway, cohort: "other" } }).verdict).toBe(
      "HOLD",
    );
    input.gateway.samples[0]![1] = Infinity;
    expect(evaluate(input).verdict).toBe("HOLD");
  });
});
