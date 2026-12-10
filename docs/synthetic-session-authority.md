# Synthetic Test authority fixture

The fixed Test drill may import `createSyntheticSessionAuthority` from
`apps/gateway/src/session-observation.ts`. It returns undefined unless deployment is exactly
`test`, origin exactly `https://apps-test.powerformer.net`, and enabled is true. Nothing in the
normal gateway entry point creates it. No production, real auth service, new storage, or public
route is part of this adapter. Use one isolated authority instance per activation; restarting or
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
