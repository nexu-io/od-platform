# ADR 0002: Single-region DynamoDB for release pointers

Status: accepted design (D8=C; technical proposal §3.2, G5-01).

## Decision

Use a small single-region DynamoDB table, with a string partition key `pk`
(`environment#app`) and string sort key `sk`. `current` holds the current
generation and schema-2 state; `audit#<16-digit generation>` holds the
immutable audit entry for that generation. Payloads are JSON strings, with
generation also stored as a numeric attribute on the current row for CAS.
No secondary index or TTL is needed for correctness. Consistent reads target
the base table, not a global replica or GSI.

The storage choice separates three lifecycles:

| Store                           | Purpose                                                         |
| ------------------------------- | --------------------------------------------------------------- |
| Shell asset archive (#105/#372) | Create-once hashed shell assets and immutable release manifests |
| App artifact store              | Immutable content-addressed app graphs, metadata and files      |
| Pointer table                   | Mutable control state and append-only audit history             |

The archive bucket policy requires conditional create and denies deletion
under `assets/*`. Updating a mutable pointer there is both incompatible with
that policy and a violation of the archive's integrity boundary. Weakening
the bucket policy or storing the current pointer alongside immutable bytes is
rejected. Git/ConfigMap rolls are too slow and couple an app release to a
deployment; a shared filesystem's lock semantics and recovery are unsuitable
as a production multi-replica control plane.

DynamoDB provides [strongly consistent base-table reads](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html)
and [conditional transactional writes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html).
One region avoids conflicting multi-region writers. An outage is not a
reason to accept stale candidates: future gateways must honor the five-second
lease and an independently validated fallback, or return 503 with no safe
graph. No cross-region failover is implied.

For gr-a, use a shared directory scoped to one environment and app with
`pointer.json`, an exclusive directory lock and same-filesystem atomic
rename. It is a mock, not a deployment decision. A failed writer can leave a
lock; confirm all writers are stopped before clearing it. The current task
does not change the deployed storage source.

## Consequences

The gateway needs only read access; release operators and the automatic
controller need separate roles and a trusted write path that enforces CAS and
the controller transition policy. Conditional audit creation is enforced by
the adapter, not a claim of tamper-proof IAM against a principal bypassing it.
Send the committed audit to Guardian independently (T2-21). No table, IAM,
networking or infra is created here. Before enabling production: provision a
regional table with encryption, backups/PITR and no audit expiry; dedicated
gateway SA/IRSA, projected credentials, STS/DynamoDB network egress and Argo
allowlist; split reader/writer identities and verify Accounts approval/role
checks. The reader must eventually use the compact current item on the
refresh path rather than downloading the management history on every request.

Since pointer rollback is independent of backend rollout, the backend must
remain compatible with the previous supported frontend (N-1 is the lower
bound, not the whole retention window). Use expand → migrate → contract and
keep the old shape until all supported frontends have left the window.
T2-18 compatibility evidence and activation gate must enforce this.
