import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { difference, quantileInterval, rateInterval } from "./confidence.ts";
import { redLines, stopEngine, type Incident } from "./engine.ts";
import { prometheusSource, sentrySource, type AggregateQuery } from "./metrics.ts";
import { defaultStopPolicy, type Metric, type Origin, type Stage } from "./policy.ts";

const stage: Stage = {
  environment: "test",
  app: "fixture",
  generation: 7,
  cohort: "document-us",
  stable: "stable-v1",
  candidate: "candidate-v2",
  rolloutId: "canary-7",
  startedAt: 1000,
  mode: "synthetic",
};
const end = 16_000;
const total = 100_000;
const metrics = defaultStopPolicy.metrics;

function rate(bad = 0, n = total) {
  return { total: n, bad };
}

function hist(index = 0, n = total, origin: Origin = "sentry") {
  const edges = [100, 200, 400, 500];
  const counts = Array.from({ length: edges.length + 1 }, (_, i) => (i === index ? n : 0));
  return {
    total: n,
    edges,
    ...(origin === "sentry"
      ? { counts }
      : { cumulative: counts.map((_, i) => (i < index ? 0 : n)) }),
  };
}

function row(metric: Metric, n: number) {
  const data = metric.kind === "rate" ? rate(0, n) : hist(0, n, metric.origin);
  return { stable: structuredClone(data), candidate: data };
}

function frame(origin: Origin, n = total, through = end) {
  return {
    stage: structuredClone(stage),
    through,
    complete: true,
    metrics: Object.fromEntries(
      metrics
        .filter((metric) => metric.origin === origin)
        .map((metric) => [metric.name, row(metric, n)]),
    ),
  };
}

function incident(
  category: Incident["category"],
  channel: Incident["channel"] = "probe",
): Incident {
  return { stage, confirmed: true, at: end, category, channel };
}

function query(value: unknown): AggregateQuery {
  return async () => value;
}

function fixture(n = total, through = end) {
  return { prometheus: frame("prometheus", n, through), sentry: frame("sentry", n, through) };
}

function sources(data: { prometheus: unknown; sentry: unknown }) {
  return [prometheusSource(query(data.prometheus)), sentrySource(query(data.sentry))];
}

async function evaluate(
  data = fixture(),
  engine = stopEngine(stage),
  now = end,
  incidents: unknown[] = [],
) {
  return engine.poll(() => now, sources(data), AbortSignal.timeout(1000), incidents);
}

describe("deterministic release evidence replays", () => {
  it.each(
    redLines.flatMap((category) =>
      (["alert", "probe"] as const).map((channel) => ({ category, channel })),
    ),
  )(
    "stops on single confirmed $category $channel without waiting for metrics",
    async ({ category, channel }) => {
      const spy = vi.fn<AggregateQuery>();
      const engine = stopEngine(stage);
      const result = await engine.poll(
        () => end,
        [prometheusSource(spy)],
        AbortSignal.timeout(1000),
        [incident(category, channel)],
      );
      expect(result).toMatchObject({ verdict: "STOP", hard: true, reason: category });
      expect(spy).not.toHaveBeenCalled();
      expect((await evaluate(fixture(), engine, end + 15_000)).verdict).toBe("STOP");
    },
  );

  it("holds for low-volume evidence and rejects unconfirmed, wrong-stage, or future events", async () => {
    const events = [
      { ...incident("login-session"), confirmed: false },
      { ...incident("payment-charge"), stage: { ...stage, app: "different" } },
      { ...incident("copyright"), at: end + 1 },
      { ...incident("bad-graph"), stage: { ...stage, mode: "observed" } },
      { ...incident("data-loss"), at: stage.startedAt - 1 },
      null,
    ];
    expect(await evaluate(fixture(10), stopEngine(stage), end, events)).toMatchObject({
      verdict: "HOLD",
      hard: false,
    });
  });

  it("holds while healthy baseline evidence warms up without claiming an unhealthy baseline", async () => {
    expect(await evaluate(fixture(100))).toMatchObject({ verdict: "HOLD", alerts: [] });
  });

  it("preserves the initial stop evidence while upgrading a statistical stop to a hard incident", async () => {
    const engine = stopEngine(stage);
    const data = fixture();
    data.prometheus.metrics["gateway-5xx"] = { stable: rate(0), candidate: rate(5000) };
    const initial = await evaluate(data, engine);
    expect(initial).toMatchObject({ verdict: "STOP", hard: false, reason: "gateway-5xx" });
    const upgraded = await evaluate(data, engine, end, [incident("data-loss")]);
    expect(upgraded).toEqual({ ...initial, hard: true, incident: "data-loss" });
    expect(await evaluate(data, engine, end, [incident("copyright")])).toEqual(upgraded);
  });

  it("holds on an invalid evaluation clock without querying sources", async () => {
    const spy = vi.fn<AggregateQuery>();
    expect(
      await stopEngine(stage).poll(
        () => Infinity,
        [prometheusSource(spy)],
        AbortSignal.timeout(1000),
        [incident("bad-graph")],
      ),
    ).toMatchObject({ verdict: "HOLD", alerts: ["clock:invalid"] });
    expect(spy).not.toHaveBeenCalled();
  });

  it("continues with sufficient healthy matched evidence", async () => {
    expect(await evaluate()).toMatchObject({ verdict: "GO", alerts: [] });
  });

  it.each(metrics.filter(({ kind }) => kind === "rate"))(
    "stops on $name absolute rate deterioration",
    async (metric) => {
      const data = fixture();
      data[metric.origin].metrics[metric.name] = { stable: rate(100), candidate: rate(2000) };
      const result = await evaluate(data);
      expect(result).toMatchObject({ verdict: "STOP", reason: metric.name, hard: false });
      expect(result.evidence.at(-1)?.lower).toBeGreaterThan(metric.threshold);
    },
  );

  it.each(["lcp", "inp"])(
    "stops on %s p75 deterioration using conservative bucket bounds",
    async (name) => {
      const data = fixture();
      data.sentry.metrics[name] = { stable: hist(0), candidate: hist(3) };
      expect(await evaluate(data)).toMatchObject({ verdict: "STOP", reason: name });
    },
  );

  it("waits on ambiguous histogram with a broad bucket or infinite tail", async () => {
    const data = fixture();
    data.sentry.metrics.lcp = { stable: hist(2), candidate: hist(2) };
    expect((await evaluate(data)).verdict).toBe("HOLD");
    data.sentry.metrics.lcp = { stable: hist(4), candidate: hist(4) };
    expect((await evaluate(data)).verdict).toBe("HOLD");
  });

  it("does not stop on high baseline with equal arms or synchronous site outage", async () => {
    const data = fixture();
    data.prometheus.metrics["gateway-5xx"] = { stable: rate(10_000), candidate: rate(10_000) };
    data.prometheus.metrics["ingress-5xx"] = { stable: rate(90_000), candidate: rate(90_000) };
    expect(await evaluate(data)).toMatchObject({
      verdict: "HOLD",
      alerts: expect.arrayContaining(["ingress-5xx:baseline-not-healthy"]),
    });
  });

  it("waits on a low-volume spike, then on inconclusive cumulative evidence", async () => {
    const engine = stopEngine(stage);
    const spike = fixture(100);
    spike.sentry.metrics.mount = { stable: rate(0, 100), candidate: rate(5, 100) };
    expect((await evaluate(spike, engine)).verdict).toBe("HOLD");
    const later = fixture(1000, end + 15_000);
    later.sentry.metrics.mount = { stable: rate(0, 1000), candidate: rate(5, 1000) };
    expect((await evaluate(later, engine, end + 15_000)).verdict).toBe("HOLD");
  });

  it.each(["prometheus", "sentry"] as const)(
    "alerts on %s disconnect and stale data",
    async (origin) => {
      const data = fixture();
      const unavailable = origin === "prometheus" ? prometheusSource : sentrySource;
      const replacement = sources(data).filter((source) => source.origin !== origin);
      const missing = await stopEngine(stage).poll(
        () => end,
        [
          ...replacement,
          unavailable(async () => {
            throw new Error("fixture outage");
          }),
        ],
        AbortSignal.timeout(1000),
      );
      expect(missing).toMatchObject({
        verdict: "HOLD",
        alerts: [`${origin}:unavailable-or-stale`],
      });
      data[origin].through = stage.startedAt;
      const now = end + 60_001;
      data[origin === "sentry" ? "prometheus" : "sentry"].through = now;
      expect(await evaluate(data, stopEngine(stage), now)).toMatchObject({
        verdict: "HOLD",
        alerts: [`${origin}:unavailable-or-stale`],
      });
    },
  );

  it("bounds a disconnected query that ignores cancellation", async () => {
    vi.useFakeTimers();
    try {
      const signal = new AbortController();
      const pending = stopEngine(stage).poll(
        () => end,
        [prometheusSource(async () => new Promise(() => {}))],
        signal.signal,
      );
      setTimeout(() => signal.abort(), 500);
      await vi.advanceTimersByTimeAsync(500);
      expect(await pending).toMatchObject({
        verdict: "HOLD",
        alerts: expect.arrayContaining(["prometheus:unavailable-or-stale"]),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("still stops with a valid breach when the other source disconnects", async () => {
    const data = fixture();
    data.sentry.complete = false;
    data.prometheus.metrics["gateway-5xx"] = { stable: rate(0), candidate: rate(5000) };
    expect(await evaluate(data)).toMatchObject({
      verdict: "STOP",
      reason: "gateway-5xx",
      alerts: ["sentry:unavailable-or-stale"],
    });
  });

  it.each([
    "future",
    "incomplete",
    "wrong-scope",
    "negative-count",
    "missing-metric",
    "broken-histogram",
    "empty-edges",
    "wrong-mode",
  ])("holds on %s aggregate", async (kind) => {
    const data = fixture();
    if (kind === "future") data.sentry.through++;
    if (kind === "incomplete") data.sentry.complete = false;
    if (kind === "wrong-scope") data.sentry.stage.generation++;
    if (kind === "wrong-mode") data.sentry.stage.mode = "observed";
    if (kind === "negative-count")
      data.sentry.metrics.mount = { stable: rate(-1), candidate: rate() };
    if (kind === "missing-metric") delete data.sentry.metrics.mount;
    if (kind === "empty-edges")
      data.sentry.metrics.lcp = {
        stable: { total, edges: [], counts: [total] },
        candidate: hist(),
      };
    if (kind === "broken-histogram")
      data.sentry.metrics.lcp = { stable: { ...hist(), total: 2 }, candidate: hist() };
    expect(await evaluate(data)).toMatchObject({
      verdict: "HOLD",
      alerts: ["sentry:unavailable-or-stale"],
    });
  });

  it("does not count repeated snapshots twice and rejects rewritten, reset or out-of-order prefixes", async () => {
    const engine = stopEngine(stage);
    const first = fixture(1000);
    const result = await evaluate(first, engine);
    expect(result.verdict).toBe("HOLD");
    for (let i = 0; i < 10; i++) expect(await evaluate(first, engine)).toEqual(result);
    const rewritten = structuredClone(first);
    rewritten.sentry.metrics.mount = { stable: rate(10, 1000), candidate: rate(20, 1000) };
    expect(await evaluate(rewritten, engine)).toMatchObject({
      verdict: "HOLD",
      alerts: ["sentry:unavailable-or-stale"],
    });
    const reset = fixture(500, end + 1000);
    expect(await evaluate(reset, engine, end + 1000)).toMatchObject({
      verdict: "HOLD",
      alerts: expect.arrayContaining([
        "sentry:unavailable-or-stale",
        "prometheus:unavailable-or-stale",
      ]),
    });
    expect(await evaluate(fixture(total, end + 2000), engine, end + 2000)).toMatchObject({
      verdict: "GO",
    });
    expect(await evaluate(first, engine, end + 2000)).toMatchObject({ verdict: "HOLD" });
  });

  it("rejects shrinking success counts and changing histogram edges across a prefix", async () => {
    const engine = stopEngine(stage);
    const initial = fixture(1000);
    await evaluate(initial, engine);
    const next = fixture(1200, end + 1000);
    next.sentry.metrics.mount = { stable: rate(250, 1200), candidate: rate(0, 1200) };
    expect(await evaluate(next, engine, end + 1000)).toMatchObject({
      verdict: "HOLD",
      alerts: ["sentry:unavailable-or-stale"],
    });
    next.sentry.metrics.mount = { stable: rate(0, 1200), candidate: rate(0, 1200) };
    next.sentry.metrics.lcp = {
      stable: { ...hist(0, 1200), edges: [101, 200, 400, 500] },
      candidate: hist(0, 1200),
    };
    expect(await evaluate(next, engine, end + 1000)).toMatchObject({
      verdict: "HOLD",
      alerts: ["sentry:unavailable-or-stale"],
    });
  });

  it("adapts Prometheus cumulative histogram buckets without interpolating quantiles", async () => {
    const metric = { name: "latency", origin: "prometheus", kind: "p75", threshold: 150 } as const;
    const engine = stopEngine(stage, { ...defaultStopPolicy, metrics: [metric] });
    const data = {
      ...frame("prometheus"),
      metrics: {
        latency: { stable: hist(0, total, "prometheus"), candidate: hist(3, total, "prometheus") },
      },
    };
    expect(
      await engine.poll(() => end, [prometheusSource(query(data))], AbortSignal.timeout(1000)),
    ).toMatchObject({ verdict: "STOP", reason: "latency" });
  });

  it("runs the read-only CLI on synthetic replay and rejects observed data", () => {
    const dir = mkdtempSync(join(tmpdir(), "od-release-stop-"));
    try {
      const path = join(dir, "fixture.json");
      const run = (mode: Stage["mode"]) => {
        writeFileSync(
          path,
          JSON.stringify({
            stage: { ...stage, mode },
            looks: [{ now: end, ...fixture(), incidents: [incident("bad-graph")] }],
          }),
        );
        return spawnSync(
          process.execPath,
          ["scripts/replay-release-stop.ts", "--replay-synthetic", path],
          { encoding: "utf8" },
        );
      };
      const result = run("synthetic");
      expect(result.status).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        mode: "synthetic",
        decisions: [{ verdict: "STOP" }],
      });
      expect(run("observed").status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("time-uniform intervals", () => {
  it("keeps histogram endpoint and rate extrema conservative", () => {
    expect(rateInterval(0, total, 0.05).lower).toBe(0);
    expect(rateInterval(total, total, 0.05).upper).toBe(1);
    expect(quantileInterval([100, 200], [0, 0, total], 0.05)).toEqual({
      lower: 200,
      upper: Infinity,
    });
  });

  it("has empirical false-stop frequency at most nominal alpha under repeated low-rate looks", () => {
    const alpha = defaultStopPolicy.alpha;
    const threshold = 0.003;
    let seed = 78137;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const trials = 1000;
    let falseStops = 0;
    for (let trial = 0; trial < trials; trial++) {
      let stable = 0;
      let candidate = 0;
      for (let n = 1; n <= 1000; n++) {
        stable += Number(random() < 0.001);
        candidate += Number(random() < 0.001 + threshold);
        if (n % 25 !== 0) continue;
        const delta = difference(
          rateInterval(candidate, n, alpha / 2),
          rateInterval(stable, n, alpha / 2),
        );
        if (delta.lower >= threshold) {
          falseStops++;
          break;
        }
      }
    }
    expect(falseStops / trials).toBeLessThanOrEqual(alpha);
    expect(falseStops).toBe(0);
  });
});
