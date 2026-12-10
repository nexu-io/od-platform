# Synthetic Test authority fixture

B exposes `createSyntheticSessionAuthority` from `apps/gateway/src/session-observation.ts` for
its fixture internals/tests; joint C wiring must use the HTTP controller below, not raw token
controls. The factory returns undefined unless deployment is exactly
`test`, origin exactly `https://apps-test.powerformer.net`, and enabled is true. The gateway entry point creates the controller only with the explicit
fixed Test restricted drill settings and shared A grant store. It remains off by default.
No production, real auth service, or actual-user route is part of this adapter. Use one isolated authority instance per activation; restarting or
closing it invalidates its tokens and keys. Do not combine counts across fixture restarts.

The trusted controller (A/C wiring) supplies the A-owned `SyntheticGate` and C-owned strong
`readGrant(grantHash, grantKeyVersion, signal)` adapter. A must validate the fixed Test synthetic
marker before constructing the gate; never accept a client-provided gate, grant, or account
generation. The controller strips synthetic markers and fixture session cookies before any product
proxy. A grant may be null when the synthetic request has no consent.

| D drill action                        | In-process authority call                                                                                                                                                                                                                                                        |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Login                                 | `issue(account, gate)`, account exactly `synthetic-a` or `synthetic-b`. Return token and expiry only to the authenticated synthetic driver.                                                                                                                                      |
| Associate                             | `bind(token, gate, explicitConsent, signal)` after A's current strong grant check with both choices; the fixture rechecks through readGrant before mutating. For an initial login with existing valid choices, explicitConsent=false; on the user's new association choice true. |
| Logout/switch                         | `revokeSession(token, gate)`; A ends/rotates the visitor grant and resets association. Switch then issues a new token for the next account.                                                                                                                                      |
| Account/global association withdrawal | `revokeAccount(token, gate)`, persist every returned account tombstone through C, then `confirmAccountRevocation(token, generation, gate)` only after all writes succeed. Until then account verification and re-enable are denied.                                              |
| Identity unavailable                  | `setAvailable(false, gate)` (true to restore).                                                                                                                                                                                                                                   |
| Fixture teardown                      | `close()`, only after the drill's restricted data deletion/teardown. Clears sessions and in-memory key roots.                                                                                                                                                                    |

Tokens are 43-character canonical unpadded base64url encoding exactly 32 bytes: ASCII `ODDRILL1`
followed by 24 CSPRNG bytes. Set only the synthetic `om_session` cookie in a private/no-store
response, fixed 30-minute maximum age, Secure/HttpOnly/SameSite=Lax/Path=/, no Domain. The
controller never accepts a supplied token as an issued session. Only the minted token table
recognizes it, storing an ephemeral keyed lookup digest, not the raw token. Maximum 128 active
fixture sessions, non-sliding expiry. A logged-in synthetic user without account consent can have
a token but cannot obtain an observation account hash.

Each account starts at generation 1. Withdrawal disables association and increments generation;
old sessions' bindings cannot verify. The authority returns idempotent tombstone targets for
retained epochs (7-day window). C owns deletion; failed persistence is not acknowledged, and the
authority remains disabled. Re-enable requires acknowledged tombstones and an explicitly chosen new
A grant issued strictly after withdrawal; generation advances again. Old grants and other devices'
old bindings never revive. No anonymous backdating or account mapping based on a credential.

The B controller calls `verify(token, grantEnvelope, signal)`. The fixture matches its token,
session, grant hash/key/generation and active account generation, then strongly reads the current
grant; rechecks after the async read and returns the shared current-request VerifiedSession.
Unknown/denied/expired/revoked resolves unknown, while unavailable or transport failures reject.
No touch or renewal. Separate in-memory random roots derive per-version account/session HMAC keys;
canonical input is `JSON.stringify(["od-traffic-v1","test",purpose,version,"motion-synthetic",id])`.
Only verified fixed synthetic account names and independently minted session IDs are inputs, never
login tokens. Account/session hashes are 64 lowercase hex, distinct across purposes/epochs. Same
account across two live sessions deduplicates only in the same authority epoch. C composes a single
canonical record; B does not write it or expose hashes in ordinary logs, metrics or traces.

Existing D scenarios remain synthetic: login before consent issues unbound token, both choices
bind, visitor-only/withdraw/expiry returns unknown, two devices share account but not session,
logout/switch revokes token and rotates A grant, outage does not change original response.

## Fixed Test HTTP controller

Use `createSyntheticSessionController({ deployment, origin, enabled, readGrant, revoke })` from
the same module. It owns the authority and returns `handle(request, gate, signal)`, `verify`, and
`close`. A/C invokes A's trusted accessor on the original ingress, then passes its exact result
to handle (never a value from the client), before any product proxy. An undefined response means
continue with the sanitized Request headers. A strips its own synthetic marker and visitor
cookies; B strips every X-OD-Drill-* header and marked fixture om_session, preserving nonfixture
cookies. C must also call the exported stateless `stripSyntheticSession(headers)` on fixed Test
before proxy even with the controller disabled or closed, to remove still-live fixture cookies
after teardown. Closing the controller disables further faults and controls. C passes only
canonical facts and B's verified result to the sink. The B observation
controller uses the original Node ingress, not the sanitized proxy copy; C must call
`createTestSessionObserver(controller.verify)` with that ingress, event-start epoch and the same
A gate. Mark returned local fault responses as gateway-origin 404 for the canonical completion.
Default-off startup never creates the controller; the reserved fixed Test path returns 404.
See [Restricted fixed Test traffic drill](traffic-drill.md) for joint activation and teardown.

Use the exported `SYNTHETIC_SESSION_CONTROL_PATH` constant for the exact POST
`/__od/traffic-drill/session` on the fixed Test host,
no query, matching Origin and Sec-Fetch-Site: same-origin, plus a valid A trusted synthetic
gate. No body is read. The fixed headers below are in addition to A's synthetic fixture
authorization; do not expose its secret or any issued token in logs, URL or response body.

| X-OD-Drill-Action | Additional fixed header                        | Outcome                                                                                                                                                                 |
| ----------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| issue             | X-OD-Drill-Account: synthetic-a or synthetic-b | 204 and synthetic om_session; refuses existing nonfixture or ambiguous session cookie, and refuses switching an already associated fixture until A resets it            |
| bind              | X-OD-Drill-Consent: explicit or existing       | 204 if current grant and binding are valid; 409 otherwise                                                                                                               |
| revoke            | X-OD-Drill-Revoke: session or account          | Session clears only the marked fixture cookie. Account keeps the cookie, disables immediately, and returns 204 only if every C tombstone write and confirmation succeed |
| availability      | X-OD-Drill-Available: 0 or 1                   | 204, simulates transport unavailable/available                                                                                                                          |

All controls reject nonfixture or ambiguous om_session cookies. All control responses are
private/no-store; invalid origin, method, query or gate is a
generic 404 without a cookie mutation. Invalid fixed input is 400, denied lifecycle state
409, failure 503. No client-supplied account generation, raw identity, or token is accepted
as authority state. Use a bounded caller deadline/abort signal. C's revoke callback receives
only the restricted account tombstone target and returns revoked/unavailable; retries after
failure are idempotent. If the fixture token expires while deletion is pending, issue a
new synthetic session for that same account and retry withdrawal; no re-enable until confirmation.

For fault scenarios send X-OD-Drill-Fault: 404 on an exact known document GET (e.g.
`/motion/editor`, browser navigate/document metadata) or exact critical same-origin API GET
(e.g. `/auth/me`, browser cors/empty metadata). Valid A trusted synthetic gate is required,
including a possible null grant for the unknown denominator; browser classification, origin
and path allowlist must pass. The fixed private/no-store 404 is local, no product outage.
Other flag values, nonfixture/ambiguous session cookies, privacy headers (DNT/GPC), untrusted
requests, unknown/asset paths, cross-site or program credentials
are never faulted; the flag is stripped before proxy. For unknown-consent denominator fault
scenarios use a synthetic request with grant=null and no DNT/GPC header.

A/C integration constraints: at an analysis epoch boundary the strong read must return the
current grant row with its correct event-time keyVersion/visitorHash (no B substitution or
cross-epoch bridge); a mismatch remains unknown. After account withdrawal and C confirmation,
re-consent requires a new A grant issued strictly after revokedAtMs, never an update of the
old or unlink-time grant. A rotation and account choice reset are mandatory on logout/switch.
