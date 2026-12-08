# ADR 0003: Generation CAS and immutable pointer audit

Status: accepted design (technical proposal §3.2, G5-01).

## Decision

Every mutation supplies the generation observed by the caller. The shared
transition function validates the proposed state and writer class; the store
commits exactly the next generation or reports conflict. Comparing just the
stable release ID is insufficient (A → B → A). Never retry a conflicting
mutation by silently rebasing it onto the latest state. A rollback is itself a
new generation. The CLI retains the #104 expected variant check as an
additional precondition.

Each generation has an immutable audit entry containing actor, UTC timestamp,
reason, source (`release`, `guard` or imported `legacy`), generation and the
complete resulting state (including approval and host evidence). The
preceding entry supplies the before-state. Entries must be contiguous, and
the current state must equal the latest entry. Callers cannot provide their own
history when performing CAS.

For DynamoDB, one TransactWriteItems commits the current row with an expected
generation condition (or absent-current condition for the first write) and
creates the generation's audit row only if absent. Either both writes succeed
or neither does. Management reads use a strongly consistent GetItem and
strongly consistent paginated Query bounded by the captured generation; later
appends cannot change that history. An incomplete or malformed history is
rejected. For the file mock, acquire the #104 lock, reread the pointer, apply
the same validation, and rename a complete new record including the previous
audit prefix. This provides atomic visibility on a shared filesystem, not
power-loss durability or resilience to out-of-band file edits.

## Schema 1 transition

A schema-1 pointer is read as v2 without writing it. Null active maps to B4;
the old audit sequence maps to consecutive generations, retaining actor,
time, reason and original host evidence (even when legacy values exceed the
new-write bounds); the current active maps to stable.
No candidacy, weight, kill or approval is invented. The environment comes
from the operator's scoped directory. Deploy a dual-format reader on all
serving hosts before migrating; old readers cannot parse v2. Stop old writers
before any migration or v2 write.

The CLI's `migrate` operation atomically rewrites the same state in v2 without
incrementing generation. Until the first v2 mutation, `rollback-migration`
reconstructs schema 1, including its original audit entries, under the same
generation check and lock. The rollback is not allowed after a v2 mutation:
schema 1 cannot represent arbitrary v2 state and dropping history would
break CAS and audit immutability. Instead use a new generation selecting the
old safe graph and keep the dual-format reader. There is no live DynamoDB
import or cutover in T2-04.

## Consequences

The local audit is the authoritative commit journal for the adapter; it is not
a substitute for independent external audit. Guardian and APE delivery,
authorization, real activation evidence, and failure recovery across storage
outages are later integration work. Until those exist, the CLI and mock are
for local development and operator validation, not a production control
plane.
