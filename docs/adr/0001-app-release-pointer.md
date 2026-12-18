# ADR 0001: One dynamic release pointer per environment and app

Status: accepted design (D2=B, D17=A; technical proposal §3.2, G5-01).

## Context

The #104 independent Motion release already has content-addressed release IDs, an
atomic schema-1 pointer, an import map bound to one document, and a packaged B4
fallback. An image digest and a frontend app release are different things. Keep
the environment registry (enabled products, service URLs, remote-delivery
permission) under Git/Orbit. The pointer cannot override that registry.

## Decision

Use one schema-2 pointer per `(environment, app)`:

```json
{
  "schema": 2,
  "environment": "local",
  "app": "motion",
  "generation": 0,
  "stable": "b4",
  "candidate": null,
  "emergencyFallback": "b4",
  "rolloutId": null,
  "weight": 0,
  "kill": false,
  "rules": [],
  "hostFingerprint": [],
  "approval": null,
  "audit": []
}
```

- Release variants are exactly `b4` or a lowercase 64-hex content ID; only
  candidate may be null. No URLs, paths, service overrides or expressions.
- Weight is an integer percent (0–100). A candidate is distinct from stable and
  emergency fallback and has a rollout ID independent of generation. No
  candidate means no rules or weight. Rules are a closed vocabulary: internal
  eligibility and an allowlist of uppercase two-letter country codes.
- `hostFingerprint` is the set of approved host build fingerprints. All remote
  targets must have a nonempty set on manual release writes. Approval is an opaque,
  nonempty reference on manual release writes; imported history can lack it. It is not
  proof of authorization. Generation 0 represents the empty B4 state.
- Kill selects emergency fallback before any candidate rule or weight. The
  release guard can only decrease weight or set kill, including when racing a
  manual publisher. Only the manually approved release path can clear kill,
  increase weight, or change graphs. The guard can kill an unapproved legacy or
  initial record without inventing approval or host evidence; guard no-ops are
  rejected. No Orbit, Kubernetes or Helm writes.
- The public document binds one graph per App. The gateway evaluates kill,
  consented verified targeting and deterministic rollout buckets over a
  leased DynamoDB snapshot. The [manual delivery policy](../production-app-delivery.md#audience-and-launch-prerequisite)
  allows a distinct, default-off verified account routing purpose pending privacy
  review. It requires empty rules and grants no statistics consent. Manual 100%
  delivery is unconditional unless killed. At intermediate weights a missing
  resolver selects stable (or emergency on kill). The legacy Motion file reader retains
  its packaged B4 fallback. See [independent releases](../motion-release.md)
  for the evaluation and Test authority boundary. Per-document OpenFeature
  evaluation and general feature projection remain separate work.

## Consequences

The v2 reader accepts schema 1 through a deterministic projection; see ADR 0003. The CLI can stage v2 metadata, but this is not an activation gate or a
production rollout. T2-18 must prove all serving and allowed rollback host
combinations using archived artifacts before enabling candidate delivery.
A packaged fallback has to be prevalidated against the backend too. Old HTML
continues to reference old immutable assets.
