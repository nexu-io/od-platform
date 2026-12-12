# Cutover statistical stop gate (operator tool)

Off by default: nothing invokes this script from the gateway, CI, deployment or
release guard. It reads one local, sanitized JSON file. It has no network or
write access to release controls.

```sh
node scripts/check-cutover-stop.ts --evaluate /path/to/evidence.json
```

The live command accepts only `mode: "observed"`. Test controls must explicitly
use the separate `--replay-synthetic` flag with `mode: "synthetic"`; either
command HOLDs on a mode mismatch. Replay alone bypasses the freshness check.

To check the six offline controls from a sanitized fixed-Test root GET capture,
run the following from the repository root.

```sh
node scripts/replay-cutover-controls.ts /path/to/c-fixed-test-probes.json
```

The capture uses `mode: "synthetic-test-probes"`, `method: "GET"`, `path: "/"`,
`from`, `through` and `cohorts.legacy` and `cohorts.gateway`. Each cohort has an
`image` and `observations` with `at`, `latencyMs` and `outcome`. The first case
replays the short capture unchanged and expects HOLD for insufficient coverage.
The other five use identical synthetic latencies on both sides before injecting
a one-window or two-window slowdown, 5xx responses or transport errors. The
summary records the input digest and each replay's windows, verdict and exit
code. A successful run verifies the controls only and cannot authorize rollout.

Input fields: `mode` ("observed" or "synthetic"), `asOf` (closed UTC window
endpoint, epoch milliseconds), `stageStartedAt` (last route/weight/version
change), `legacy` and `gateway`. Each series has a common bounded `cohort`
label (exact route, method, region, measurement layer and workload class),
`release`, distinct `capture` receipt IDs, `from` (inclusive) and `through`
(exclusive) epoch milliseconds, `complete` (boolean), and `samples` (tuples of
completion timestamp, positive end-to-end duration in milliseconds, and outcome
"ok", "5xx" or "error"). Classify transport timeouts, aborted attempts and
unexpected non-5xx failures as "error"; expected application statuses are "ok".
Each attempt, including failed attempts, contributes exactly once.

The collector owner must attest complete coverage for both _concurrent_ arms,
including edge failures, all serving replicas, stable versions, deduplication,
clock alignment and consistent latency/outcome semantics. Use separate cohorts
for SSE, routes, regions and request types; do not mix populations or extrapolate
sampled traces. No adapter or collection infrastructure is installed by this PR.
Do not turn a histogram percentile, missing series or a sampled log into request
samples. Receipt IDs refer to independent sanitized collection records.

At each evaluation, the last two disjoint five-minute windows slide with
`asOf`; both arms need at least 1,000 samples per window, full coverage, and
no stage change inside the last ten minutes. Observed inputs must be at most
two minutes old. The empirical nearest-rank p99 includes failed requests.
A breach is p99 at least 20% above legacy, HTTP 5xx rate at least one percentage
point above legacy, or total error rate at least one percentage point above
legacy (5xx included). Two breached windows STOP (exit 2); one breach, invalid,
stale or insufficient evidence HOLD (exit 1); otherwise GO (exit 0).
Output includes window counts, p99, rates, deltas, limits and receipt IDs.
Synthetic mode is solely for replay controls, never a live Go receipt.

These are proposed relative thresholds, not a confidence interval or an
absolute SLO. Verify each signed cohort plus absolute SLOs and business/red-line
checks separately. Any confirmed routing, security, billing or data-loss
incident overrides statistics immediately. Latch STOP externally; future GO
does not resume traffic or replace human approval. Low volume or missing
telemetry cannot authorize promotion.

The separate [online release stop engine](release-stop.md) shares the verdict
and freshness contract; it uses cumulative aggregate confidence sequences for
candidate rollout stages instead of this operator cutover's relative two-window
policy. It does not consume these raw samples or run this heuristic on every
online look.
