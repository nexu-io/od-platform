# Test-only session observation contract

This is a synthetic Test adapter boundary, not a deployed identity pipeline. The normal entry point
does not configure the adapter. Production cannot enable it. No identity data is persisted.

- Admission: fixed Test host, GET, explicit document or same-origin critical API paths, browser
  metadata, no conflicting classification, no Authorization header or privacy signal. The current
  HTTP observation hook only admits completed gateway-origin errors without an upstream response.
  Route families and wildcards are insufficient.
- A owns the trusted synthetic gate and visitor consent, verifies the local signed policy, both
  choices, scope, active grant generation, latest withdrawal, fixed original expiry, idle expiry
  and approved eligibility.
  B accepts its structured `SyntheticGate` result, never a client claim or a raw consent Cookie.
  No grant or denied account association means unknown before reading the login cookie. A rejected
  entry is not attempted; the caller treats an absent result as unknown.
- B accepts one canonical `om_session` (32-byte unpadded base64url, 43 characters) from a Cookie
  header of at most 8192 characters. The verifier receives only this session token and the
  grant hash, grant key version, generation, and event-time analysis key version. No visitor
  hash or other cookie reaches the authority.
- `verify(token, grant, signal)`: a trusted synthetic authority in Test; any future real authority
  must perform an authenticated, read-only, consistent check of the OIDC browser session, the
  current grant generation/choices, account permission and account-global withdrawal epoch.
  Denied/invalid/revoked/expired sessions resolve `{ state: "unknown" }`; transport or service
  failure rejects. No cache or session touch. Return only the current-request `VerifiedSession`.
- Verified results contain `state: "authenticated"`, account and session hashes (64 lowercase
  hex characters, separate HMAC-SHA256 Test/Motion/purpose keys), `keyVersion`,
  `accountGeneration`, `checkedAtMs`, and `expiresAtMs`. Versions and generations are positive
  safe integers; analysis key version is `1 + floor(eventTimeMs / (30 * 86400000))`, based on
  request-start UTC. The check time and minimum session/authorization expiry are UTC milliseconds.
  No cross-version mapping or inference from a login token. Motion is the authority namespace.
- C composes A's same grant and B's verified output into one canonical completion; B does not call
  a sink or form a visitor-account link. The future sink must validate current grant generation,
  account withdrawal tombstones, expiry, idempotency and deletion before storage. No anonymous
  backfill without a proved unique active session, both effective grants and no intervening
  logout/switch/withdrawal. Ordinary telemetry contains bounded auth state only, no hash; identity
  coverage remains not_collected until a restricted sink accepts the canonical fact.

Checks start after HTTP completion, with no response changes. A 75 ms deadline, four outstanding
verifications, eight fresh checks per second (burst eight), 16 waiters per lookup, 250 ms
transport-failure-only cache (64 entries), and one-second circuit break after three failures
within a one-second gap bound work per process. A half-open breaker permits one probe. A future
authority must enforce a fleet budget. An uncooperative adapter retains its slot until settlement.
No verified, denied, revoked or expired result is cached. Joining requests must precede the
authoritative check time (same-millisecond ordering is ambiguous); clocks must be synchronized.
Late results are ignored. Cooldown keys are ephemeral digests, not observation IDs. Shutdown
flushes pending ordinary observations once as unknown.

Existing Motion `/auth/me` is unsuitable: it may touch session state and write its cache, returns
business identity fields, and has no observation consent check. Real authority, synthetic fixture
wiring, consent, restricted sink and end-to-end isolation remain separate integration gates.
