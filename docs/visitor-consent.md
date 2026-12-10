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
visitor cookie. Account association is hard-disabled. Invalid state, GPC/DNT,
expiry or missing authorization yields unknown, never zero.

`__Host-od-consent` contains signed policy version, two choices and issue/expiry
times, no ID. `__Host-od-vid` contains a signed 128-bit random identifier and
issue time. Both have fixed 30-day Secure/HttpOnly/Lax/host-only lifetimes.
The gateway removes both cookies from other gateway routes and upstream
responses; neither is output to analytics or request logs. Authorization is
a bounded in-memory HMAC-keyed table, with a 7-day idle limit, fixed expiry,
and immediate deletion on withdrawal. A process restart invalidates all grants
and signatures. This proves single-process semantics only.

Gate 2 requires a shared restricted, expiring authorization store and
authoritative logout/switch integration; the synthetic actions do not prove
real account transitions, global account withdrawal, or deletion of persisted
analytics. Do not use this fixture for actual users or enable it on a
multi-replica deployment. The fixed Test rehearsal must validate shared-cache
bypass and restore the ordinary disabled multi-replica configuration afterwards.
