# Test statistics consent and release admission

This Test protocol uses a current server-granted statistics preference for release admission.
[Manual account routing](production-app-delivery.md#audience-and-launch-prerequisite) is a
separate, default-off purpose pending privacy review. It neither reads nor grants this consent.
The statistics protocol supports an explicitly approved synthetic cohort on the fixed Test host
only. It does not enable production release cohorts.

## Identity and choice protocol

- For a document navigation, admission requires a verified Test-only Cloudflare Access JWT
  for a distinct application audience. The allowlist contains only approved synthetic account IDs.
  In the configured Motion browser session, the server consults the product's `/auth/me` endpoint,
  passing exactly the shared session cookie and requiring OIDC/session-cookie authentication.
  Use its AMR `user.appUserId` (canonical account identifier), not its local `user.id`. Older
  responses without the canonical identifier, invalid sessions, ambiguous cookies, unknown
  identities, and unavailable authorities are ineligible. An absent configured session cookie is
  anonymous only without another configured product's session or an Authorization header.
- An anonymous browser receives a five-minute pending, random 256-bit visitor identifier only
  when opening the consent protocol. The cookie is signed, Secure, HttpOnly, SameSite=Lax and
  host-only (`__Host-`); no grant is created by reading. An explicit grant extends validity up
  to 24 hours from initial issuance, never beyond that absolute lifetime. Expiry produces a new
  visitor identity on a later choice. Account and visitor namespaces are disjoint; never migrate
  consent between them. Signing key rotation does not change the store lookup key or cohort.
- `GET /__od/statistics-consent/v1` from the same origin returns only `granted`, `blocked` and
  a five-minute opaque revision challenge. No account/visitor ID or session credential is in the JSON.
  `POST` to the same path requires the exact Test Origin, same-origin fetch metadata, no
  query/body, and the explicit choice header (`x-od-statistics-choice: grant|revoke`) and
  revision challenge (`x-od-statistics-revision`). The challenge binds the resolved subject and
  the current server record revision. A successful conditional write returns 204; conflicting
  revisions return 409 and require a fresh read and explicit retry. A failed or ambiguous write
  is not proof of revocation.
- The gateway never accepts a client-supplied account, region, eligibility or asserted consent.
  Each navigation independently resolves the subject and strongly reads the current grant.
  DNT or GPC, missing/expired consent, access rejection, read failures or exceeded deadlines
  yield no candidate. Internal targeting uses the server's approved internal account subset.
  Country targeting has an optional server adapter for verified ingress metadata; no trustworthy
  country source is connected by default. Arbitrary inbound country headers never qualify.
- The gateway uses a purpose-separated HMAC of the subject kind and ID as the remote table
  key. The table holds only the opaque key, random revision, choice, logical expiry and TTL.
  A revocation writes a tombstone; physical deletion is deferred past challenge validity
  (including clock skew) so a delayed initial-state request cannot recreate a grant. Physical
  DynamoDB TTL deletion is asynchronous; the gateway checks logical expiry on every read.
  No local disk, durable session cache, request log or product HTML contains these subjects,
  cookies or revision challenges. The reserved visitor cookie is stripped from product traffic
  and product Set-Cookie responses. No tracking event or visitor-to-account mapping is added.

Reads and writes have separate bounded in-flight limits and a 1.2s deadline, no retries or
positive authorization cache. A timeout does not free a slot until its underlying task settles.
The deadline covers identity and grant storage together. The existing document binding evaluates
once per navigation, so a confirmed withdrawal affects the next full navigation; already
delivered immutable graphs remain unchanged.

The existing Privacy settings page always retains the local usage-data tracking control.
When admitted in Test, a separate, explicitly labeled Test release-selection control reads the
server authority state. The local tracking preference and release-selection choice have distinct
scopes: neither control silently changes the other, and a legacy unset/default-allowed local
preference never becomes a server grant. Release-selection grant and withdrawal require user
action; failures are surfaced and can be retried. Local tracking can be opted out even when
release-selection consent is absent, expired, loading, or unavailable. When the authority is
disabled or the browser is outside the approved scope, only the existing tracking control is shown.

## Test-only runtime registration

All variables are optional and default to disabled/unset; the gateway reads them in `env.ts`.

| Variable                                | Type/meaning                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `OD_STATISTICS_CONSENT_ENABLED`         | Exact `1` enables the Test-only adapter; unset/`0` disables it.                                    |
| `OD_STATISTICS_CONSENT_ROLE_ARN`        | Dedicated `refly-test-od-statistics-consent` IRSA role ARN; no ambient role or reused reader role. |
| `OD_STATISTICS_CONSENT_CONFIG_FILE`     | Absolute path of the same restricted mounted JSON on every replica.                                |
| `OD_STATISTICS_CONSENT_ACCESS_ISSUER`   | Approved HTTPS Cloudflare Access issuer.                                                           |
| `OD_STATISTICS_CONSENT_ACCESS_AUDIENCE` | Separate approved synthetic Access audience (not Design's audience).                               |

The mounted JSON has these required fields (values must be supplied outside source control):

| Field              | Type/meaning                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `enabledUntil`     | Integer UTC epoch milliseconds; a separately approved synthetic window, at most seven days ahead. |
| `keys.active`      | String signing key version, positive decimal.                                                     |
| `keys.signing`     | Map of up to four version strings to independently generated 32-byte base64url signing keys.      |
| `keys.lookup`      | Independently generated 32-byte base64url lookup key; shared across replicas.                     |
| `approvedAccounts` | At most 64 AMR canonical synthetic account IDs; no real accounts.                                 |
| `internalAccounts` | Subset of the approved accounts.                                                                  |

Rotate signing keys in two phases: distribute the new verification key to all replicas first,
then activate its version on all replicas. Retire the previous key only after all cookies and
choice challenges signed with it expire. Never reuse keys, table rows or the Access audience
from the synthetic traffic drill. Replacing the independent lookup key makes existing grants
unreachable; use a fresh key/table scope for a new synthetic exercise when prior consent must not
carry over. Keep replica clocks synchronized; issuance allows a small bounded skew, and expiry
is checked against the local clock.

Required dedicated infrastructure (not provisioned by this change): DynamoDB table
`refly-test-od-statistics-consent` in us-east-1, string hash key `subject`, TTL attribute
`deleteAfter`, encryption at rest, deletion protection; IRSA restricted to GetItem and PutItem on
this table for the fixed Test gateway service account. Store the versioned key configuration in a
separate restricted Secrets Manager container and mount it read-only using the approved secrets
delivery path. No secrets are generated or embedded by the gateway. Infrastructure follows the
infra/cloud state-first reviewed-plan process.

## Verification and release boundary

- Local tests exercise two independently constructed authorities using separate key-ring instances
  and one CAS store, canonical account resolution, logout/switch, signed-cookie rotation,
  expired/unknown identity, privacy signals, competing writes, stale revision, store outage,
  deadlines, reserved-cookie isolation, and the real Node HTTP request listener. The document
  test verifies both gateways bind stable before grant, candidate after grant and stable after
  a withdrawal committed through the other gateway.
- Live Test validation needs an approved isolated synthetic Access application/ingress,
  dedicated keys and table/role, synthetic AMR accounts with the canonical account ID available,
  two replicas on the same image and config, and a coordinated fixed Test deployment window.
  Do not deploy while another Test experiment holds the environment.
- Production is a separate design approval: confirm the identity contract and complete trusted
  ingress country source, purpose and scope of explicit consent across account/device changes,
  retention/deletion ownership, key rotation and operational budget, and privacy/security
  approval. Use an independent production authority, not these synthetic resources. No production
  IAM, table, secret, pointer or runtime enablement is part of this change.
