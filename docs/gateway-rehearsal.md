# Gateway cutover rehearsal

The same opt-in suite runs against a disposable lane, fixed Test, and the private
production rehearsal host. It changes no routing or deployment, does not create
projects, does not call payment or model generation, and uses read-only browser
navigation. Never use the public Motion Test host for a platform rehearsal.

```sh
OD_SMOKE_BASE_URL=https://gr-a.powerformer.net \
OD_REHEARSAL_DIGEST=sha256:<64-hex-index-digest> \
pnpm e2e:motion rehearsal.spec.ts
```

Supply the digest from the approved deployment observation (not from the page
being tested). Run from a private machine with access to the host, using
`OD_SMOKE_STORAGE_STATE` only for Access authentication if needed; the product
must be anonymous for the 19-path and MCP challenge checks. Never commit browser
state or capture traces with credentials. A nonzero exit is a failed gate; skipped
tests are missing evidence, not passes.

- Split phase (default): checks 19 representative HTTP routes, exact release
  header/meta, API error shape, same-origin OAuth discovery and MCP challenge,
  current immutable bytes, negative cache behavior, an original deferred document,
  and tracking configuration. HTTP ownership is indirect; separately compare
  the live Ingress and TargetGroupBindings to the 19-path matrix.
- Archive: specify `OD_REHEARSAL_ORIGIN_URL` (approved pod/Service forward),
  `OD_REHEARSAL_ARCHIVE_MANIFEST` (prior immutable release JSON) and
  `OD_REHEARSAL_ARCHIVE_ASSET` (a verified archived-only JS/CSS key). Repeat for
  each serving Pod and supported release. Header hit and SHA-256 must both match;
  an edge hit cannot prove a cold origin read.
- Legacy phase: `OD_REHEARSAL_PHASE=legacy` checks all 22 same-origin 302
  redirects, original query order, and no-store. For the live private rehearsal
  set `OD_REHEARSAL_SPLIT_SIGNAL` and `OD_REHEARSAL_CUTBACK_SIGNAL` to fresh local
  file paths. A separate authorized operator makes the entrance-only PR changes,
  verifies live state, then creates each signal. The test keeps the original
  legacy and shell tabs alive, then verifies explicit safe reload after cutback.
  It cannot deploy or change the entrance itself. Also use the actual original
  tabs to check editor/settings lazy modules, project revision and export before
  and after cutback; do not claim original module success from a fresh reload.
- Session: with explicit `OD_REHEARSAL_AUTH_STATE` and `OD_SMOKE_PROJECT_ID`
  for an isolated authorized fixture, verify session-cookie attributes, project
  read and an editor EventSource. Real OIDC/One Tap, refresh/logout, payment
  return, long-lived SSE and MCP session continuity across the operator window
  need authorized QA evidence in addition to the public protocol probes.
- Tracking: `OD_REHEARSAL_TRACKING_READBACK` is a sanitized array of aggregate
  records (event, rows, unique_events, matching_event_ids) from the approved
  collector filtered by this run ID, environment, product and UTC interval.
  The QA operator independently verifies event fields and sends only aggregate
  evidence. Configuration enabled alone is not proof of delivery.

Before any production window, require fixed Test evidence and Orbit
`test_verified`, archive receipts matching the exact digest, two ready pods,
approved private origin and Access, API/auth/payment compatibility and separate
pre-reviewed entry and inverse PRs. Freeze gateway, API, workers, campaign and
configuration versions until the round-trip completes. Compare live manifests,
actual imageIDs, Pod UIDs, readiness and shared API semantics; no release or
database migration may coincide with the entrance change (P-07). Check origin
and edge cache behavior for document/API/503 responses; do not induce an outage.
Record any unobserved 503 as unverified. Preserve old assets through the supported
rollback horizon and leave the gateway serving until old-tab acceptance finishes.
