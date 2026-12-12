# Internal operations evidence

[The v1 schema](../registry/ops-event.schema.json) describes restricted server-to-server
receipts. The [synthetic example](../fixtures/ops/events.v1.json) follows an export on
the Motion surface of the Game app. Each producer has its own request and event IDs.
Keep these receipts out of gateway HTTP logs, client tracking, public APIs and metric labels.

| Kind       | Source                     | Evidence                                                                                       |
| ---------- | -------------------------- | ---------------------------------------------------------------------------------------------- |
| attempt    | Product entry              | Eligibility, absolute deadline, expected billing, cohort and generation fixed before execution |
| terminal   | Same product or its worker | Result and available artifact metadata, even if the client disconnected                        |
| settlement | AMR                        | Authorization and ledger revisions, state and opaque references only                           |
| readback   | Platform verifier          | Four independent comparisons and a reference to restricted evidence                            |

Use UTC epoch milliseconds for instants and integer milliseconds for queue duration.
IDs and references are random UUIDv4 values. Scope references to the tenant, including
a separate scope for guests. Reuse the operation reference on idempotent retries.
Use explicit nulls for inapplicable nullable fields. Missing release information is
`unknown`. Unknown comparisons block acceptance. Only a previously signed rule can
make a comparison `N/A`. The example deliberately has an unknown ledger match.

Validate as JSON Schema 2020-12 with unevaluated properties enforced. Reject additional
fields before storage. Bind environment, region and producer to the authenticated
source independently. Join on environment, app, workspace and operation reference.
Quarantine mismatched scope, impossible timestamps and conflicts. Keep late results
distinct from successful delivery within the original deadline.

## Compatibility

Install readers first. Within v1, add only optional fields after readers accept them.
Before rolling readers back, stop emitting the new fields and drain outstanding
receipts. For a semantic change, dual-write the current and preceding major versions with the
same event ID. Dispatch each version to its own validator. Quarantine unsupported
versions. Deduplicate exact retries by environment, service, schema version and event
ID. Different content under that key is a conflict. Compare common normalized fields
across versions before counting each environment, service and event ID once. Prefer
the newer receipt. Hold decisions that need evidence missing from the older version.

Run `pnpm test scripts/lib/ops-event.test.ts`. As v1 is the first version, the tests
simulate a successor requiring an extra verification bit. They exercise both arrival
orders, retries, data conflicts and older-only evidence. The replay is a fixture.
Delivery, storage, authorization and readback remain separate implementation work.
