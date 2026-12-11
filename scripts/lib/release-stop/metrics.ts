import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../../registry/motion-delivery.ts";
import type { Metric, Origin, Stage } from "./policy.ts";

type Rate = { kind: "rate"; bad: number; total: number };
type Histogram = { kind: "p75"; edges: number[]; counts: number[]; total: number };
export type Distribution = Rate | Histogram;
type Aggregate = {
  stable: Distribution;
  candidate: Distribution;
};

export type Snapshot = {
  origin: Origin;
  stage: Stage;
  through: number;
  metrics: ReadonlyMap<string, Aggregate>;
};

type Query = {
  stage: Stage;
  through: number;
  metrics: readonly Metric[];
};

export async function withSignal<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let cancel: (() => void) | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        cancel = () => reject(new Error("Metric query deadline exceeded"));
        signal.addEventListener("abort", cancel, { once: true });
      }),
      Promise.resolve().then(run),
    ]);
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}

export type AggregateQuery = (query: Query, signal: AbortSignal) => Promise<unknown>;
export type MetricSource = {
  origin: Origin;
  read(query: Query, signal: AbortSignal): Promise<Snapshot>;
};

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Invalid aggregate object");
  return value;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function distribution(value: unknown, metric: Metric): Distribution {
  const { total, bad, edges, counts, cumulative } = object(value);
  if (!count(total)) throw new Error("Invalid aggregate count");
  if (metric.kind === "rate") {
    if (!count(bad) || bad > total) throw new Error("Invalid rate aggregate");
    return { kind: "rate", total, bad };
  }
  if (
    !Array.isArray(edges) ||
    edges.length === 0 ||
    !edges.every(
      (edge, i) => typeof edge === "number" && Number.isFinite(edge) && edge > (edges[i - 1] ?? 0),
    )
  )
    throw new Error("Invalid histogram edges");
  const raw = metric.origin === "prometheus" ? cumulative : counts;
  if (!Array.isArray(raw) || raw.length !== edges.length + 1 || !raw.every(count))
    throw new Error("Invalid histogram counts");
  const disjoint =
    metric.origin === "prometheus" ? raw.map((bucket, i) => bucket - (raw[i - 1] ?? 0)) : raw;
  if (!disjoint.every(count) || disjoint.reduce((sum, bucket) => sum + bucket, 0) !== total)
    throw new Error("Incomplete histogram");
  return { kind: "p75", edges: [...edges], counts: [...disjoint], total };
}

function decode(origin: Origin, query: Query, input: unknown): Snapshot {
  const { stage, through, complete, metrics } = object(input);
  if (
    !isDeepStrictEqual(stage, query.stage) ||
    complete !== true ||
    !count(through) ||
    through < query.stage.startedAt ||
    through > query.through
  )
    throw new Error("Unmatched or incomplete aggregate scope");
  const rows = object(metrics);
  return {
    origin,
    stage: query.stage,
    through,
    metrics: new Map(
      query.metrics.map((metric) => {
        const { stable, candidate } = object(rows[metric.name]);
        return [
          metric.name,
          {
            stable: distribution(stable, metric),
            candidate: distribution(candidate, metric),
          },
        ];
      }),
    ),
  };
}

function source(origin: Origin, query: AggregateQuery): MetricSource {
  return {
    origin,
    async read(request, signal) {
      const scoped = { ...request, metrics: request.metrics.filter((m) => m.origin === origin) };
      return decode(origin, scoped, await query(structuredClone(scoped), signal));
    },
  };
}

export function prometheusSource(query: AggregateQuery) {
  return source("prometheus", query);
}

export function sentrySource(query: AggregateQuery) {
  return source("sentry", query);
}

export function extendsDistribution(before: Distribution, after: Distribution) {
  if (before.kind === "rate" && after.kind === "rate")
    return after.bad >= before.bad && after.total - after.bad >= before.total - before.bad;
  if (before.kind === "p75" && after.kind === "p75")
    return (
      isDeepStrictEqual(before.edges, after.edges) &&
      after.counts.every((n, i) => n >= before.counts[i]!)
    );
  return false;
}
