# Standalone release guard

The [release stop engine](release-stop.md) evaluates a single immutable
rollout stage. The controller is a separate control-plane component,
not a gateway request handler. This PR installs **no live service,
credentials, IAM grants, probe destinations, alert delivery or deployment**.

## Configuration and actions

The composition API is `releaseGuard(config, ports)` in
`scripts/lib/release-stop/controller.ts`. The host can call
`run(abortSignal)` for continuous observation or `tick(abortSignal)`
for a single observation. Concurrent tick callers share one in-flight
observation; the loop does not overlap ticks.

| Setting                | Default                                                                            | Meaning                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `mode`                 | `shadow`                                                                           | `shadow` records the proposed action; `advise` records an advisory; neither writes; `enforce` explicitly enables CAS      |
| `evidenceMode`         | `synthetic`                                                                        | Enforce requires an explicit `observed` authority and restricted writer; synthetic replay never writes                    |
| `key`                  | Required                                                                           | Exact environment and app, not a cross-app writer                                                                         |
| `cohort`               | Required                                                                           | Fixed matched population and scope in stop-engine envelopes                                                               |
| `statisticalAction`    | `zero-weight`                                                                      | Set candidate percentage to 0; optional `kill`                                                                            |
| `policy`               | Engine defaults                                                                    | See [sequential decision parameters](release-stop.md)                                                                     |
| Probe/alert poll       | 15s                                                                                | Simultaneous independent lightweight probes and alert-queue query; no wait for aggregate evidence after hard confirmation |
| Per-operation deadline | 3s pointer read; 3s per incident channel; 5s aggregates; 5s CAS; 1s per event sink | Deadlines bound the observer; authoritative storage CAS may have an uncertain result on timeout                           |

The controller reads and validates the scoped pointer and its append-only
audit history. Candidate stages use the pointer generation, rollout ID,
stable/candidate identities, cohort and most recent audit timestamp. A
new generation starts a new stage; backward, rewritten same-generation
reads or a forked audit prefix are rejected. No active candidate is idle (HOLD, no actions).
Confirmed hard incidents trigger kill and zero weight; statistical STOP
zeroes weight unless kill was selected or any targeted rule exists.
Targeted rules outrank percentage so reducing percentage alone cannot
stop those cohorts (#233). GO, HOLD, missing telemetry or no candidate
never promotes or clears kill.

Inject read-only metric adapters, an alert incident reader and a probe
reader. Both incident readers return scoped incident lists from trusted
authorities; an empty successful result means all configured checks
completed without a confirmed incident. An exception, deadline, malformed/mismatched incident or missing
channel holds even if metrics would GO; independent valid STOP still
overrides. Alert readers must retain confirmed events until their stage
is consumed; probes check all five red lines and graph reachability every
poll. Native alert/probe clients are not installed by this PR. Transport
implementations must honor abort signals; timed-out results are ignored.

An action is tied to the generation actually observed. No mutation is
rebased on a conflict; a later tick obtains a fresh pointer and fresh
stage evidence. A timeout after a CAS starts is an unknown outcome,
not a claim of failure or success. The next read reconciles the committed
generation. The same-generation CAS cannot apply twice; no retry may
implicitly authorize an action against a newer release.

## Write authority and audit

The observer receives only `GuardWriter.reduce(intent, signal)`, never
a raw `PointerStore`, release writer or DynamoDB write client.
`authorizeGuardWriter` is the trusted permission-boundary adapter:
instantiate it on the writer side using an authenticated, scoped guard
identity (not caller-provided actor/source). It only accepts the exact
environment/app, expected generation, weight/kill reduction and bounded
reason. It independently denies increases, unkill, no-ops and wrong
scope before CAS. It constructs the audit actor, time and **fixed
`source: "guard"`** itself. The existing storage transition in
`pointers/model.ts` independently rejects all guard increases, unkill,
graph/rule/approval changes and no-ops; both file and Dynamo CAS enforce
it and atomically commit the immutable audit entry (#233 / ADR 0003).

The permission adapter is a callable authority boundary, not an IAM role
or network authorization endpoint. When deploying across processes,
bind it behind an authenticated guard-only operation in the trusted
writer service. Do **not** give the observer raw DynamoDB transaction
permissions or the release writer's credential: table/item IAM scope
alone cannot enforce the JSON state transition. The writer host may own
the existing store credential, scoped to its approved environment/app.
Live service/identity grants and transport authentication require
separate review and approval; no actual grants are changed here.

Every observation supplies a record event containing mode, evidence
mode, scope, generation/stage, verdict and bounded reasons, proposed
intent and outcome. Shadow and advise use this record port without
appending pointer audit entries; successful enforce writes use the
existing atomic pointer audit journal. In advise/enforce an optional notify port receives
STOP or unhealthy/degraded observations; shadow only records these events. Neither record forwarding
(Guardian) nor Feishu/APE Bell delivery is wired; replay emits local JSON
only. Sink failures surface as bounded alert codes in the returned
observation and never cause a promotion or undo a kill.

## Local replay and fixed Test readiness

```sh
pnpm exec vitest run scripts/lib/release-stop/ apps/gateway/src/pointers/store.test.ts
node scripts/replay-release-guard.ts --shadow-synthetic /path/to/fixture.json
node scripts/replay-release-guard.ts --advise-synthetic /path/to/fixture.json
```

The fixture contains `pointer` (a full valid v2 pointer with synthetic
audit), `cohort` and `looks`. Looks use the same `now`, `prometheus`,
`sentry` and `incidents` envelope shapes as release-stop replay, with
stage mode `synthetic` and scope derived from the pointer. The input
file is never modified; output is one synthetic record per look.
Replay supports no enforce flag and constructs no writer.

The controller tests use a simulated clock, injected synthetic incident
and aggregate ports, a local memory CAS and a temporary file store.
They prove both writer and storage restrictions, one next-poll STOP/CAS
for each of the six probe incident categories, alert STOP, shadow/advise
no writes, targeted kill, zero-weight decline, stale/conflicting generation
and source/probe failure. These are local synthetic tests, not evidence of
a fixed Test or production SLA.

After the fixed Test lock and the coordinator's approvals, run shadow
against authorized aggregate queries for at least two weeks or three
complete candidate cycles, then observe advise. Use a dedicated test
App/partition and approved synthetic identities, pinned stable/candidate/
fallback graphs, isolated writer authority, and two gateway replicas
with equal release/registry digests. Check probe event timestamps,
verdict and committed generation, then poll **new documents** on both
replicas (old immutable documents remain pinned). Demonstrate confirmed
incidents and bad graph give a STOP/action within 60s; in an explicitly
authorized enforce drill, prove candidate traffic ceases at p99 <=5s
and max <=10s after the CAS. Exercise targeted and percentage cohorts,
source outage/lag, low traffic, and attempted guard increase/unkill.
Record actor/source/generation and before/after state, and verify no
other environment/app's pointer changes. Restore/re-authorize only
through an approved human release path. Do not enable production
enforce without explicit owner review of collection quality, α budgets,
thresholds, write authority, shadow/advise evidence and drill results.
