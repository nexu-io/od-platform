# Online release stop decision

The decision engine is read-only; it has no live collector, credentials,
probe client, alert delivery or pointer writer. The [standalone release guard](release-guard.md)
consumes its decision. The replay command only accepts synthetic input.
The existing [cutover stop gate](cutover-stop.md) remains the operator's
legacy-to-gateway gate with its approved relative p99 and two-window policy.
Both use the same verdict/freshness primitives. Do not run that sliding-window
heuristic as an additional online statistical test.

## Policy

| Metric                                                   | Source                 | Candidate excess over concurrent stable |
| -------------------------------------------------------- | ---------------------- | --------------------------------------- |
| Mount and preload failure rates                          | Sentry                 | 0.003 (0.3 percentage points) each      |
| Gateway and ingress 5xx rates                            | Prometheus (APE Glass) | 0.005 (0.5 percentage points) each      |
| LCP and INP population p75                               | Sentry histograms      | More than 150 ms each                   |
| Business failure rate (bad outcomes / eligible attempts) | Prometheus             | 0.005 (proposed; configurable)          |

Proposed defaults: stage-family alpha 0.05; 100 samples per arm per metric as
a floor (not sufficient on its own); maximum closed-prefix lag 60 seconds.
Rate metrics also have a configurable 5% stable-arm health ceiling: a
synchronously unhealthy baseline does not authorize GO even if the differential
is small. An inconclusive baseline holds without an unhealthy-baseline alert;
a confirmed unhealthy baseline alerts. The business event and denominator, all caps, histogram schemas and
thresholds require product/data/SRE approval before live use.

STOP on the first confirmed scoped alert or probe incident in any of:
login/session, payment/charge, data loss, unauthorized access, copyright, or
bad release graph. No statistics or healthy source is required. The engine
latches STOP for the stage, retaining the original reason and evidence; a
subsequent first hard incident can upgrade a statistical STOP. A controller should consume confirmed alert events
and check its independent lightweight synthetic probes at least every 15 s.
These are incident inputs from trusted operational authorities, not browser
reports or user-supplied assertions.

Absent a hard incident, STOP if the lower confidence bound on the absolute
candidate-minus-stable difference reaches the configured rate threshold or
strictly exceeds the p75 threshold. GO only when every metric has sufficient,
fresh evidence and its upper confidence bound excludes the corresponding
deterioration, and the baseline health conditions pass. HOLD otherwise.
GO means "continue this observation"; it does not authorize a weight increase.
Missing, malformed, incomplete, stale, revised or nonmonotone source evidence
produces HOLD and a bounded source alert unless independent valid evidence
already calls for STOP.

## Statistical guarantee and limitations

Each metric has two arms. Partition the stage family error budget equally
across metrics and arms. For arm budget `a`, spend
`a/(n(n+1))` at every integer sample count `n >= 1`; the sum is `a`.
For binary rates invert the two one-sided Bernoulli Chernoff KL bounds with
threshold `log(2 n(n+1)/a)/n`, rounding the numerical endpoints outward.
For quantiles use the two-sided Dvoretzky–Kiefer–Wolfowitz CDF band with
radius `sqrt(log(2 n(n+1)/a)/(2n))`. Invert the band at 0.75, using
only histogram bucket edges, never interpolating quantiles or treating
a percentile as a raw sample. The open-ended final bucket has no finite
upper endpoint. Delta bounds are candidate lower minus stable upper and
candidate upper minus stable lower; JSON represents unbounded endpoints as
null.

The union bound gives simultaneous coverage at all sample counts, across
both arms and every configured metric; arbitrary look times, unequal arm
counts and repeated looks do not increase stage-family error above alpha.
This is a conservative always-valid confidence sequence, not a fixed-look
normal approximation. It assumes IID outcomes within each matched arm
(for each metric), invariant definitions and a fixed data-generating
distribution during the stage. Dependence across metrics/arms does not
invalidate the union bound. Strong within-arm clustering, drifting mixture,
selection bias, adaptive cohort definitions and repeated stage resets
are not covered by that guarantee. Budget across multiple stages/apps
separately; restarting a process must query the same stage prefix, not
start a new statistical trial. Incident and baseline health rules are
operational rules, not statistical false-positive claims.

The proof is conditional on an honest complete collection contract; monotone
counts alone cannot prove correct deduplication or stationary sampling.
Small counts, coarse histograms and small effects near thresholds can
remain inconclusive for a long time. This limitation is preferable to
claiming an unjustified one-hour statistical decision.

## Read-only aggregate query boundary

`prometheusSource(query)` and `sentrySource(query)` adapt the injected
aggregate-query transport to a shared distribution model. The callable
receives the exact environment, app, generation, rollout identity, stable
and candidate release labels, fixed cohort label, stage start and mode,
closed time cutoff, and metric definitions assigned to that source. It
also receives an abort signal. The collector owner must attest concurrent,
matched populations, all replicas and attempts exactly once, complete
unsampled counts (including failed attempts), stable histogram edges in
milliseconds, and correct cohort/release assignment.

A response envelope is:

```json
{
  "stage": {
    "environment": "test",
    "app": "fixture",
    "generation": 7,
    "cohort": "document-us",
    "rolloutId": "canary-7",
    "stable": "stable-v1",
    "candidate": "candidate-v2",
    "startedAt": 1000,
    "mode": "synthetic"
  },
  "through": 16000,
  "complete": true,
  "metrics": {
    "gateway-5xx": {
      "stable": { "total": 100000, "bad": 10 },
      "candidate": { "total": 100000, "bad": 20 }
    }
  }
}
```

Include every configured metric for that source. All counts are safe,
nonnegative integer counts since the same immutable stage start through
the closed cutoff, not rolling-window counts or Prometheus extrapolated
fractional increases. Rate rows contain `total` and `bad` for each arm;
histogram rows contain `total`, strictly increasing positive finite `edges`,
and one more bucket count than edge count (overflow). Prometheus uses
`cumulative` bucket counts including +Inf; Sentry uses disjoint `counts`.
Adapters reject incompatible totals or schemas rather than filling missing
series with zero. A stage prefix may be repeated but never rewritten;
successes, failures and histogram buckets cannot shrink. Collectors must
handle counter resets, deduplication, watermark closure and scope before
returning an envelope. No raw event, user identity, request body, access
token or credential is needed by the engine. The native network/query
clients and their authentication are explicitly out of scope until approved.

## Replay

```sh
pnpm exec vitest run scripts/lib/release-stop/engine.test.ts scripts/lib/cutover-stop.test.ts
node scripts/replay-release-stop.ts --replay-synthetic /path/to/fixture.json
```

The CLI expects `{ "stage": stage, "looks": [...] }` with synthetic mode,
nondecreasing simulated clock `now`, `prometheus` and `sentry` envelopes,
and optional `incidents` array per look. Each incident contains the matching
stage, `category`, `channel` ("alert" or "probe"), `confirmed: true`, and
`at` (epoch ms within stage). Missing envelopes model source outage.
Exit 0 = GO, 1 = HOLD/invalid replay, 2 = STOP. Output is explicitly
synthetic and never an observed receipt. Replays cover the six incident
classes on both channels, small counts, high baseline, synchronized outage,
spikes, individual metric deterioration, coarse/overflow histograms,
staleness, disconnection, deadlines, scope and prefix integrity. The seeded
1,000-trial rate simulation checks repeated looks at low baselines/traffic
against nominal alpha; it is not a substitute for the mathematical guarantee.
