import { isRecord } from "../../../registry/motion-delivery.ts";
import { isDeepStrictEqual } from "node:util";
import { difference, quantileInterval, rateInterval } from "./confidence.ts";
import {
  extendsDistribution,
  withSignal,
  type Distribution,
  type MetricSource,
  type Snapshot,
} from "./metrics.ts";
import {
  defaultStopPolicy,
  fresh,
  validPolicy,
  validStage,
  type Stage,
  type StopPolicy,
  type StopVerdict,
} from "./policy.ts";

export const redLines = [
  "login-session",
  "payment-charge",
  "data-loss",
  "unauthorized-access",
  "copyright",
  "bad-graph",
] as const;
type RedLine = (typeof redLines)[number];
export type Incident = {
  stage: Stage;
  category: RedLine;
  channel: "alert" | "probe";
  confirmed: boolean;
  at: number;
};

export function scopedIncident(event: unknown, stage: Stage, now: number): event is Incident {
  return (
    isRecord(event) &&
    typeof event.confirmed === "boolean" &&
    redLines.some((category) => event.category === category) &&
    (event.channel === "alert" || event.channel === "probe") &&
    isDeepStrictEqual(event.stage, stage) &&
    typeof event.at === "number" &&
    Number.isSafeInteger(event.at) &&
    event.at >= stage.startedAt &&
    event.at <= now
  );
}

type Evidence = {
  metric: string;
  stableSamples: number;
  candidateSamples: number;
  lower: number;
  upper: number;
};

export type Decision = {
  verdict: StopVerdict;
  reason: string;
  alerts: string[];
  hard: boolean;
  incident?: RedLine;
  evidence: Evidence[];
};

function interval(value: Distribution, alpha: number) {
  return value.kind === "rate"
    ? rateInterval(value.bad, value.total, alpha)
    : quantileInterval(value.edges, value.counts, alpha);
}

function compatible(before: Snapshot | undefined, next: Snapshot) {
  if (!before) return true;
  if (next.through < before.through) return false;
  if (next.through === before.through) return isDeepStrictEqual(next, before);
  return [...before.metrics].every(([name, old]) => {
    const current = next.metrics.get(name);
    return (
      current &&
      extendsDistribution(old.stable, current.stable) &&
      extendsDistribution(old.candidate, current.candidate)
    );
  });
}

export function stopEngine(stage: Stage, config = defaultStopPolicy) {
  if (!validPolicy(config) || !validStage(stage)) throw new Error("Invalid release stop policy");
  const policy: StopPolicy = structuredClone(config);
  const scope = structuredClone(stage);
  const history = new Map<string, Snapshot>();
  let stopped: Decision | undefined;
  const evaluate = (
    now: number,
    snapshots: readonly Snapshot[],
    incidents: readonly unknown[] = [],
  ): Decision => {
    if (stopped?.hard) return structuredClone(stopped);
    if (!Number.isSafeInteger(now) || now < scope.startedAt)
      return stopped
        ? structuredClone(stopped)
        : {
            verdict: "HOLD",
            reason: "invalid-clock",
            alerts: ["clock:invalid"],
            hard: false,
            evidence: [],
          };
    const incident = incidents.find(
      (event): event is Incident => scopedIncident(event, scope, now) && event.confirmed,
    );
    if (incident)
      stopped = stopped
        ? { ...stopped, hard: true, incident: incident.category }
        : {
            verdict: "STOP",
            reason: incident.category,
            alerts: [],
            hard: true,
            evidence: [],
            incident: incident.category,
          };
    if (stopped) return structuredClone(stopped);

    const alerts: string[] = [];
    const valid = new Map<string, Snapshot>();
    for (const origin of new Set(policy.metrics.map((metric) => metric.origin))) {
      const matches = snapshots.filter((snapshot) => snapshot.origin === origin);
      const snapshot = matches[0];
      if (
        matches.length !== 1 ||
        !snapshot ||
        !isDeepStrictEqual(snapshot.stage, scope) ||
        snapshot.through < scope.startedAt ||
        !fresh(snapshot.through, now, policy.maxLagMs) ||
        !compatible(history.get(origin), snapshot)
      ) {
        alerts.push(`${origin}:unavailable-or-stale`);
        continue;
      }
      history.set(origin, structuredClone(snapshot));
      valid.set(origin, snapshot);
    }
    let go = alerts.length === 0;
    const evidence: Evidence[] = [];
    const alpha = policy.alpha / (2 * policy.metrics.length);
    for (const metric of policy.metrics) {
      const data = valid.get(metric.origin)?.metrics.get(metric.name);
      if (
        !data ||
        data.stable.kind !== metric.kind ||
        data.candidate.kind !== metric.kind ||
        Math.min(data.stable.total, data.candidate.total) < policy.minSamples
      ) {
        go = false;
        continue;
      }
      const stable = interval(data.stable, alpha);
      const candidate = interval(data.candidate, alpha);
      const delta = difference(candidate, stable);
      evidence.push({
        metric: metric.name,
        stableSamples: data.stable.total,
        candidateSamples: data.candidate.total,
        ...delta,
      });
      if (
        metric.kind === "rate" ? delta.lower >= metric.threshold : delta.lower > metric.threshold
      ) {
        stopped = { verdict: "STOP", reason: metric.name, alerts, hard: false, evidence };
        return structuredClone(stopped);
      }
      if (
        !(metric.kind === "rate" ? delta.upper < metric.threshold : delta.upper <= metric.threshold)
      )
        go = false;
      if (metric.baselineLimit !== undefined && stable.upper > metric.baselineLimit) {
        go = false;
        if (stable.lower > metric.baselineLimit) alerts.push(`${metric.name}:baseline-not-healthy`);
      }
    }
    return {
      verdict: go ? "GO" : "HOLD",
      reason: go ? "within-confidence-limits" : "insufficient-evidence",
      alerts,
      hard: false,
      evidence,
    };
  };
  return {
    async poll(
      clock: () => number,
      sources: readonly MetricSource[],
      signal: AbortSignal,
      incidents: readonly unknown[] = [],
    ) {
      const now = clock();
      const immediate = evaluate(now, [], incidents);
      if (immediate.verdict === "STOP" || immediate.reason === "invalid-clock") return immediate;
      const results = await Promise.allSettled(
        sources.map((source) =>
          withSignal(
            () => source.read({ stage: scope, through: now, metrics: policy.metrics }, signal),
            signal,
          ),
        ),
      );
      return evaluate(
        clock(),
        results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
      );
    },
  };
}
