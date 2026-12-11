import { fresh, type StopVerdict } from "./release-stop/policy.ts";

const windowMs = 5 * 60 * 1000;
const minSamples = 1000;
const maxLagMs = 2 * 60 * 1000;
const p99Increase = 0.2;
const errorIncrease = 0.01;
type Outcome = "ok" | "5xx" | "error";
type Sample = [number, number, Outcome];
type Series = {
  cohort: string;
  release: string;
  capture: string;
  from: number;
  through: number;
  complete: boolean;
  samples: Sample[];
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function label(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_./:@-]{1,160}$/.test(value);
}

function isSample(value: unknown): value is Sample {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    timestamp(value[0]) &&
    typeof value[1] === "number" &&
    Number.isFinite(value[1]) &&
    value[1] > 0 &&
    (value[2] === "ok" || value[2] === "5xx" || value[2] === "error")
  );
}

function parseSeries(value: unknown): Series | undefined {
  const { cohort, release, capture, from, through, complete, samples } = record(value);
  if (
    !label(cohort) ||
    !label(release) ||
    !label(capture) ||
    !timestamp(from) ||
    !timestamp(through) ||
    through <= from ||
    typeof complete !== "boolean" ||
    !Array.isArray(samples) ||
    !samples.every((sample) => isSample(sample) && sample[0] >= from && sample[0] < through)
  )
    return undefined;
  return { cohort, release, capture, from, through, complete, samples };
}

function summarize(series: Series, start: number, end: number) {
  const samples = series.samples.filter(([time]) => time >= start && time < end);
  const durations = samples.map(([, duration]) => duration).toSorted((a, b) => a - b);
  const count = samples.length;
  const serverErrors = samples.filter(([, , outcome]) => outcome === "5xx").length;
  const errors = samples.filter(([, , outcome]) => outcome !== "ok").length;
  return {
    count,
    serverErrors,
    errors,
    p99Ms: durations[Math.ceil(0.99 * count) - 1] ?? null,
    serverErrorRate: count ? serverErrors / count : null,
    errorRate: count ? errors / count : null,
  };
}

function compare(legacy: Series, gateway: Series, start: number, end: number) {
  const before = summarize(legacy, start, end);
  const after = summarize(gateway, start, end);
  const covered = [legacy, gateway].every(
    (series) => series.complete && series.from <= start && series.through >= end,
  );
  const sufficient = covered && before.count >= minSamples && after.count >= minSamples;
  const p99Ratio =
    after.p99Ms !== null && before.p99Ms !== null ? after.p99Ms / before.p99Ms : null;
  const serverErrorDelta =
    before.serverErrorRate !== null && after.serverErrorRate !== null
      ? after.serverErrorRate - before.serverErrorRate
      : null;
  const errorDelta =
    before.errorRate !== null && after.errorRate !== null
      ? after.errorRate - before.errorRate
      : null;
  const breaches = [];
  if (sufficient) {
    if (p99Ratio !== null && p99Ratio >= 1 + p99Increase - 1e-12) breaches.push("p99");
    if (serverErrorDelta !== null && serverErrorDelta >= errorIncrease - 1e-12)
      breaches.push("5xx");
    if (errorDelta !== null && errorDelta >= errorIncrease - 1e-12) breaches.push("error");
  }
  return {
    start,
    end,
    before,
    after,
    covered,
    sufficient,
    p99Ratio,
    serverErrorDelta,
    errorDelta,
    breaches,
  };
}

export function evaluateCutover(
  input: unknown,
  evaluatedAt = Date.now(),
  expectedMode: "observed" | "synthetic" = "observed",
) {
  const { asOf, stageStartedAt, mode, legacy: rawLegacy, gateway: rawGateway } = record(input);
  const policy = { windowMs, minSamples, maxLagMs, p99Increase, errorIncrease, requiredWindows: 2 };
  const legacy = parseSeries(rawLegacy);
  const gateway = parseSeries(rawGateway);
  if (
    !timestamp(asOf) ||
    asOf < 2 * windowMs ||
    !timestamp(stageStartedAt) ||
    stageStartedAt > asOf ||
    (mode !== "observed" && mode !== "synthetic") ||
    !legacy ||
    !gateway ||
    legacy.cohort !== gateway.cohort ||
    legacy.capture === gateway.capture
  )
    return { verdict: "HOLD" as StopVerdict, reason: "INVALID_OR_UNMATCHED_INPUT", policy };

  if (mode !== expectedMode)
    return {
      verdict: "HOLD" as StopVerdict,
      reason: "INPUT_MODE_MISMATCH",
      mode,
      expectedMode,
      policy,
    };

  const windows = [
    compare(legacy, gateway, asOf - 2 * windowMs, asOf - windowMs),
    compare(legacy, gateway, asOf - windowMs, asOf),
  ];
  const isFresh = mode === "synthetic" || fresh(asOf, evaluatedAt, maxLagMs);
  const valid =
    isFresh &&
    stageStartedAt <= asOf - 2 * windowMs &&
    windows.every((window) => window.sufficient);
  const breached = windows.filter((window) => window.breaches.length > 0).length;
  const verdict: StopVerdict = !valid
    ? "HOLD"
    : breached === 2
      ? "STOP"
      : breached === 1
        ? "HOLD"
        : "GO";
  return {
    verdict,
    reason: !isFresh
      ? "STALE_OR_FUTURE_WINDOW"
      : !valid
        ? "INSUFFICIENT_STAGE_COVERAGE_OR_SAMPLES"
        : breached === 2
          ? "SUSTAINED_BREACH"
          : breached === 1
            ? "ONE_WINDOW_BREACH"
            : "WITHIN_LIMITS",
    mode,
    asOf,
    stageStartedAt,
    evaluatedAt,
    cohort: legacy.cohort,
    legacy: { release: legacy.release, capture: legacy.capture },
    gateway: { release: gateway.release, capture: gateway.capture },
    policy,
    windows,
  };
}
