import { isRecord } from "../../../registry/motion-delivery.ts";

export type StopVerdict = "STOP" | "HOLD" | "GO";

export type Origin = "prometheus" | "sentry";

export type Stage = {
  environment: string;
  app: string;
  generation: number;
  cohort: string;
  rolloutId: string;
  stable: string;
  candidate: string;
  startedAt: number;
  mode: "observed" | "synthetic";
};

export function validStage(value: unknown): value is Stage {
  if (!isRecord(value)) return false;
  const { environment, app, generation, cohort, rolloutId, stable, candidate, startedAt, mode } =
    value;
  return (
    [environment, app, cohort, rolloutId, stable, candidate].every(
      (label) => typeof label === "string" && /^[a-zA-Z0-9_./:@-]{1,160}$/.test(label),
    ) &&
    stable !== candidate &&
    typeof generation === "number" &&
    Number.isSafeInteger(generation) &&
    generation >= 0 &&
    typeof startedAt === "number" &&
    Number.isSafeInteger(startedAt) &&
    startedAt >= 0 &&
    (mode === "synthetic" || mode === "observed")
  );
}

export type Metric = {
  name: string;
  origin: Origin;
  kind: "rate" | "p75";
  threshold: number;
  baselineLimit?: number;
};

export type StopPolicy = {
  alpha: number;
  minSamples: number;
  maxLagMs: number;
  metrics: readonly Metric[];
};

export const defaultStopPolicy: StopPolicy = {
  alpha: 0.05,
  minSamples: 100,
  maxLagMs: 60_000,
  metrics: [
    { name: "mount", origin: "sentry", kind: "rate", threshold: 0.003, baselineLimit: 0.05 },
    { name: "preload", origin: "sentry", kind: "rate", threshold: 0.003, baselineLimit: 0.05 },
    {
      name: "gateway-5xx",
      origin: "prometheus",
      kind: "rate",
      threshold: 0.005,
      baselineLimit: 0.05,
    },
    {
      name: "ingress-5xx",
      origin: "prometheus",
      kind: "rate",
      threshold: 0.005,
      baselineLimit: 0.05,
    },
    { name: "lcp", origin: "sentry", kind: "p75", threshold: 150 },
    { name: "inp", origin: "sentry", kind: "p75", threshold: 150 },
    {
      name: "business-failure",
      origin: "prometheus",
      kind: "rate",
      threshold: 0.005,
      baselineLimit: 0.05,
    },
  ],
};

export function validPolicy(policy: StopPolicy) {
  const { alpha, minSamples, maxLagMs, metrics } = policy;
  return (
    Number.isFinite(alpha) &&
    alpha > 0 &&
    alpha < 1 &&
    Number.isSafeInteger(minSamples) &&
    minSamples > 0 &&
    Number.isSafeInteger(maxLagMs) &&
    maxLagMs > 0 &&
    metrics.length > 0 &&
    new Set(metrics.map(({ name }) => name)).size === metrics.length &&
    metrics.every(
      ({ name, kind, origin, threshold, baselineLimit }) =>
        /^[a-z][a-z0-9-]{0,63}$/.test(name) &&
        (kind === "rate" || kind === "p75") &&
        (origin === "sentry" || origin === "prometheus") &&
        Number.isFinite(threshold) &&
        threshold > 0 &&
        (kind !== "rate" || threshold < 1) &&
        (baselineLimit === undefined ||
          (Number.isFinite(baselineLimit) &&
            baselineLimit > 0 &&
            (kind !== "rate" || baselineLimit <= 1))),
    )
  );
}

export function fresh(through: number, now: number, maxLagMs: number) {
  return Number.isSafeInteger(through) && through <= now && now - through <= maxLagMs;
}
