# Test-only session observation contract

This is an adapter boundary for synthetic Tests, not a deployed identity pipeline. The gateway's
normal entry point does not configure the adapter. Production cannot enable it. Nothing is signed,
issued, refreshed, stored, or sent to an external destination by this component.

- Admission: fixed Test host, GET, explicit document or same-origin critical API paths, browser
  metadata, no conflicting classification, no Authorization header or privacy signal. Only completed
  gateway-origin errors without an upstream response qualify. Route families and wildcard paths
  are not sufficient. Unsupported devices, dynamic documents and all other requests remain unknown.
- `authorize(cookie)`: a trusted, bounded, synchronous gate. Verify the local signed policy, both
  choices, scope, active device grant, latest local withdrawal, expiry and approved region/age.
  No reading the visitor identifier before consent, no IO or refresh. Return an opaque authority-bound
  grant proof and expiry, or nothing. Client claims alone are not a grant.
- `verify(token, proof, signal)`: authenticated internal authority call only, not a public route.
  Motion must check the live OIDC browser session, both local grant choices, account permission and
  withdrawal epoch from a consistent read; no cache or session touch. Return nothing for denied,
  revoked, expired or indeterminate identity. Transport failures reject. Return only a keyed
  account hash, keyed session hash (both 256-bit lowercase hex, independent Test/Motion/purpose
  domains), key version, authority check time and earliest expiry in UTC milliseconds.
  The stable account namespace is Motion until any cross-product mapping is approved.
- `record(fact)`: a trusted, bounded, synchronous restricted sink admission, returning true only
  if accepted. No ordinary logs, Loki, metrics, Sentry, traces or analytics. A future sink must
  enforce withdrawal tombstones, expiry, idempotency and deletion before storing any queued facts.
  The gateway emits only bounded auth state/coverage to ordinary telemetry. It does not form
  visitor-account links; a separate restricted component must prove one unique active visitor
  session matching the authoritative session, with both effective grants and no intervening
  logout/switch/withdrawal. Without that proof, do not merge anonymous and account observations.

The gateway starts checks after response completion, with no response changes. It uses a 75 ms
deadline, four outstanding verifications, eight fresh checks per second (burst eight), at most 16
waiters per lookup, a 250 ms cache of transport failures only (64 entries), and a one-second
circuit break after three failures. Limits are per gateway process, not fleet-wide; the authority
must enforce a fleet budget. An uncooperative adapter retains its outstanding slot until settlement.
No positive, revoked, expired or denied result is cached. Coalesced results are accepted only for
joining requests that started strictly before the authoritative check time (same-millisecond
ordering is ambiguous); clocks must be synchronized.
Late results are ignored. Cooldown keys are ephemeral process-keyed digests, not observation IDs.

Existing Motion `/auth/me` is unsuitable: it performs ordinary auth, may touch session state and
write its cache, returns business identity fields, and has no observation-specific consent check.
The production transport, consent adapter, authority-side revocation proof, restricted sink and
end-to-end isolation are separate blockers, not implied by this synthetic contract.
