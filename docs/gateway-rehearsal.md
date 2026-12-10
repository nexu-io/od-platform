# Gateway cutover rehearsal

The separate, opt-in Playwright config targets a disposable lane, fixed Test,
or private production rehearsal host. It is never selected by the ordinary
Motion smoke runner. No routing/deployment, project writes, payments, or model
generation are performed, and traces/screenshots/video are disabled.

```sh
OD_REHEARSAL_BASE_URL=https://gr-a.powerformer.net \
OD_REHEARSAL_DIGEST=sha256:<64-hex-index-digest> \
pnpm --filter @opendesignai/e2e exec playwright test -c playwright.rehearsal.config.ts
```

Supply the digest from the approved deployment observation (not from the page).
Only gr-a, apps-test, and apps-staging are allowed. The suite refuses missing or
invalid target/digest. Use the independent `OD_REHEARSAL_ACCESS_STATE` (absolute
path or repository relative) for Access authentication only if needed; the
product must be anonymous for public HTTP/MCP probes. Do not commit any state.
A nonzero exit is a failed check. Diagnostic runs may skip tests with missing
inputs; skipped means unverified. For an acceptance run set
`OD_REHEARSAL_STRICT=1`, which requires the phase-specific external evidence
and fails closed on missing prerequisites.

- Split phase (default): checks 19 representative HTTP routes, exact release
  metadata, API error shape, same-origin OAuth discovery and MCP challenge,
  current immutable bytes, negative cache behavior, an original deferred
  document, and tracking configuration. HTTP ownership is indirect; separately
  compare live Ingress and TargetGroupBindings to the 19-path matrix.
- Archive: specify `OD_REHEARSAL_ORIGIN_URL` (approved loopback pod/Service
  port-forward), `OD_REHEARSAL_ARCHIVE_MANIFEST` (prior immutable release JSON)
  and `OD_REHEARSAL_ARCHIVE_ASSET` (verified archived-only JS/CSS key). Repeat
  for each serving Pod and supported release. Origin digest, header hit and
  SHA-256 must all match; an edge hit cannot prove a cold origin read.
- Legacy phase: `OD_REHEARSAL_PHASE=legacy` checks all 22 same-origin 302
  redirects, original query order, and no-store. For a live private rehearsal
  set `OD_REHEARSAL_SPLIT_SIGNAL` and `OD_REHEARSAL_CUTBACK_SIGNAL` to fresh local
  file paths. The separately authorized operator verifies each entrance-only
  PR and live state before creating the corresponding signal. Test holds the
  original legacy and shell docs, navigates to editor without a new document,
  and separately validates safe reload after cutback. To check existing MCP
  stream and tools/list during the same window, give
  `OD_REHEARSAL_MCP_SESSION_FILE` (private JSON with exact origin, authorization,
  sessionId, optional cookie, acquired by QA out of band); no registration,
  token exchange or tool invocation is done. Stream end or any RPC failure fails
  the check. Keep credentials outside the repository.
- Session: explicit `OD_REHEARSAL_AUTH_STATE` (combined Access and product
  state) and `OD_REHEARSAL_PROJECT_ID` for an isolated authorized read-only
  fixture verify cookie attributes, project read and the editor SSE stream. In
  the legacy round-trip the same connection is held across both signals without
  reconnecting. Real OIDC/One Tap, refresh/logout, payment return and actual
  project save/export require approved QA evidence.
- Tracking: `OD_REHEARSAL_TRACKING_READBACK` is sanitized collector JSON
  containing origin, runId, environment, startUtc, endUtc, rows (array of event,
  rows, unique_events, matching_event_ids). Set `OD_REHEARSAL_TRACKING_RUN_ID`
  and `OD_REHEARSAL_TRACKING_ENV` to the approved run. Collector query must
  restrict product, run ID, environment and UTC interval; QA independently
  checks accepted counts, event fields and actual delivery. Configuration
  enabled alone is not proof.

## Independent Game entry acceptance

This is an opt-in check for the later platform migration, not a gate on the
standalone Game release. Keep all probes on fixed Test or private staging.

In addition to the original HTTP and Motion bookmark checks, use
`OD_REHEARSAL_GAME_MODE=platform` or `standalone` with
`OD_REHEARSAL_GAME_DEEP_LINK=/game/<approved-path>`. The deep link must come from
the approved Game route contract. Both modes require an artifact-approved,
product-specific visible `OD_REHEARSAL_GAME_READY_SELECTOR`. Platform mode requires registry membership,
the expected shell digest, an actual Game mount and preserved query/fragment
on canonical and legacy bookmarks. Standalone mode requires the canonical
URLs to stay unchanged, no shell release or shell frame, and the ready marker.
Platform mode requires split phase. The registry membership check runs during
split phase. Without a Game mode
the original Motion-owned /game HTTP contract remains in effect.

For fixed Test split phase set `OD_REHEARSAL_QA_FIXTURES` (required in strict mode) to a private file supplied by the
QA fixture owner, with exactly two separately authorized synthetic accounts:

```json
{
  "origin": "https://apps-test.powerformer.net",
  "featureSnapshot": { "generation": 1, "digest": "<64-hex-policy-digest>" },
  "accounts": [
    {
      "storageState": "<private-state-A>",
      "accountId": "<qa-A>",
      "workspaceId": "<ws-A>",
      "projectId": "<project-A>",
      "featureEnabled": true
    },
    {
      "storageState": "<private-state-B>",
      "accountId": "<qa-B>",
      "workspaceId": "<ws-B>",
      "projectId": "<project-B>",
      "featureEnabled": false
    }
  ]
}
```

Each state must contain only the fixed Test origin's cookies and local storage.
At least one account must be expected denied; kill may deny both.
Inputs must be independently observed/approved, not derived from the responses
being tested. The two contexts only read their own account summary, active
workspace, project and Test feature probe; there is no login, workspace switch,
project write or flag mutation. Repeat with a fresh fixture expectation after
an authorized kill/restore, comparing observed snapshot generation/digest.
This tests the scoped decision endpoint, not proof of a business feature kill.
Real controls, pointer readbacks, private symbol receipts, ingress ownership and
same-digest runtime observations remain separate operator evidence. Public
source map denial alone is not proof of private symbol upload.

Before production require fixed Test acceptance and Orbit test_verified,
required archive receipts matching exact digest, two ready pods, private Access
and origin isolation, per-host API/auth/payment compatibility, and separate
pre-reviewed entrance and inverse PRs. Freeze gateway, API, workers, campaign
and config versions. Compare actual manifests, imageIDs, Pod UIDs, readiness
and common API semantics. No release or DB migration may coincide with entrance
change (P-07). Inspect origin and edge cache behavior for document/API/503
responses; never induce outage, mark unobserved 503 unverified. Retain old assets
and gateway through the supported rollback horizon and old-tab acceptance.
