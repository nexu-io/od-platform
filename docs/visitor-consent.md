# Synthetic visitor consent rehearsal (Gate 1 only)

The gateway owns `POST /__od/visitor-consent`. It is disabled by default and
cannot be enabled in production or preview deployments. This is an isolated
synthetic-browser fixture, not a released privacy UI or a source of account
identity or visitor counts.

Set `OD_VISITOR_CONSENT_ENABLED=1` only for a single-process local or fixed Test
rehearsal. Set `OD_VISITOR_CONSENT_ORIGIN` to an exact origin:
`http://localhost:<port>` with `OD_DEPLOYMENT_ENV=local`, or
`https://apps-test.powerformer.net` with `OD_DEPLOYMENT_ENV=test`.
Inject a dedicated synthetic-only 256-bit random hex gate through
`OD_VISITOR_CONSENT_GATE`. Never put the gate in shell bundles, configuration
commits, browser persistence, traces or logs. Disable the fixture before
returning Test to multiple replicas.

The synthetic control sends the gate in `X-OD-Synthetic-Consent`, only to this
endpoint, and one `X-OD-Consent-Action` value:

| Action                         | Behavior                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `bootstrap`                    | Check signed preference, then signed visitor and current authorization; never issue or renew cookies.                |
| `accept`                       | Explicit opt-in; if no valid authorization, revoke any supplied old valid visitor and issue an independent new pair. |
| `withdraw`, `logout`, `switch` | Revoke the supplied visitor authorization and expire both cookies; a new explicit choice is required.                |

All responses are private/no-store, and only a successful explicit choice
can create cookies. The JSON response has only `state: "active" | "unknown"`.
Missing or invalid gate, origin or fetch-site is rejected without reading the
visitor cookie. Account association is hard-disabled in standalone mode. Invalid state, GPC/DNT,
expiry or missing authorization yields unknown, never zero.

`__Host-od-consent` contains signed policy version, two choices and issue/expiry
times, no ID. `__Host-od-vid` contains a signed 128-bit random identifier and
issue time. Both have fixed 30-day Secure/HttpOnly/Lax/host-only lifetimes.
The gateway removes both cookies from other gateway routes and upstream
responses; neither is output to analytics or request logs. Authorization is
a bounded in-memory HMAC-keyed table, with a 7-day idle limit, fixed expiry,
and immediate deletion on withdrawal. A standalone process restart invalidates all grants
and signatures. This proves single-process semantics only.

Gate 2 requires a shared restricted, expiring authorization store and
authoritative logout/switch integration; the synthetic actions do not prove
real account transitions, global account withdrawal, or deletion of persisted
analytics. Do not use this fixture for actual users or enable it on a
multi-replica deployment. The fixed Test rehearsal must validate shared-cache
bypass and restore the ordinary disabled multi-replica configuration afterwards.

## Joint synthetic integration contract

The optional injected `shared: { store, keys, cookieSigningKey }` on gateway consent settings
selects the restricted `GrantStore` from `registry/visitor-consent.ts`.
Without it the standalone rehearsal remains unchanged; an unavailable shared
adapter never falls back to process-local authorization. The producer calls
the accessor returned by `registerVisitorConsent(...)` with the
original request, immutable UTC event-start milliseconds and its trusted
known-document/critical-API eligibility decision **before** stripping reserved
cookies and the synthetic gate header. The accessor returns only
`SyntheticGate`; a trusted fixture without effective consent is a denominator
with null grant. A request with any Authorization header is also a denominator
without a grant; its visitor cookie is not read. The gateway still strips raw
values downstream. The producer
must not integrate this accessor with ordinary logs, metrics or third parties.

The injected key lookup supplies an independent in-memory key per purpose
and version. Grant keys are pinned to the issuance UTC epoch; visitor keys
use the event-time 30-day UTC epoch, with no cross-epoch bridge. No raw
identifier goes to the adapter. Create is conditional generation 1, refresh
updates existing matching generation without rolling cookie expiry, and
choice changes advance the generation. The store must enforce immutable issue/
absolute expiry, nondecreasing analysis epoch and idle expiry, and conditional
existing-row generation. Adapter calls have bounded deadlines. A read returns
null only for authoritative absent/inactive; unavailable reads reject or abort.
Confirmed absence permits cookie cleanup and fresh explicit opt-in, not a
claim of deleting expired facts. Revocation checks retained fact epochs and
the current grant epoch before reporting success. A failed revoke denies
further matching grant use in the running synthetic gateway, bounded by the
idle/absolute expiry; it is not a durable revocation acknowledgment.

In shared mode only, `link` is the separate affirmative account-link choice
after effective visitor consent: change only the signed preference and
generation, never renew the original expiry. `unlink` revokes the old grant
and rotates to a visitor-only grant with no extension of its original expiry;
if rotation cannot complete, fail closed and clear the revoked pair.
Account/session hashes and global account withdrawal remain the authoritative
B/C integration's responsibility. No shared grant adapter is wired to a
production or actual-user store by this PR.

The Test integration may construct `createSyntheticVisitorKeys(deployment,
settings)` from `visitor-grants.ts` after the explicit environment settings
have passed the fixed Test gate, and inject its result as
`shared: { store, ...keyMaterial }` with the restricted `GrantStore`.
It returns no key material outside that scope. The independent cookie signing
key must be at least 32 bytes and not reused as a grant or visitor key.
The provider is process-local for synthetic Test only; if signing material
is lost, an unverified old shared cookie cannot acknowledge revocation.
If construction fails, keep joint collection disabled, never substitute
a standalone grant store. Keys are random per purpose/epoch in process
memory; visitor keys retire seven days after epoch end, grant keys thirty
days after epoch end, and old versions are never regenerated. Revocation
covers active grants and their retained fact epochs; expired or lost-grant
deletion and durable key management are separate Gate 2 prerequisites.
