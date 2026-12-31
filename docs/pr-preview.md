# PR frontend preview (D41)

Frontend-only PRs use the fixed Test gateway, not a per-PR deployment or stable
release pointer. Backend PRs use an Orbit Test App Lane. This initial platform
implementation serves a complete immutable frontend graph from an independent
origin, with mock data. A live Test API, QA identity, callback origin and any
additional proxy routes require separate product and security acceptance.

## Deployment contract (off by default)

The operator may set `OD_PR_PREVIEW_CONFIG` to a readable JSON configuration
file, **only** with `OD_DEPLOYMENT_ENV=test` or `gr-a`. The gateway reserves
`od-pr-<hostLabel>-<PR>.<domain>` and `od-pr-control.<domain>` in the
`powerformer.net` zone, including subdomains, in all deployments. The legacy
`pr-ui.gr-a.powerformer.net` remains reserved. Production cannot activate
preview by supplying the config file; unknown deployment identities and
staging are also off. Non-preview paths on a preview origin are denied rather
than falling back to the shell, API, archive or stable registry.

Example shape (replace each placeholder with an approved, non-production
binding; credentials are mounted as files, never embedded in the config):

```jsonc
{
  "domain": "powerformer.net",
  "accessIssuer": "https://<approved-team>.cloudflareaccess.com",
  "publicKeyPath": "/preview-config/publisher-public.pem",
  "controlTokenPath": "/preview-secrets/control-token",
  "reservedAudiences": ["<fixed Test Access AUD, 64 hex characters>"],
  "sources": [
    { "repo": "owner/product", "app": "alpha", "workflowId": 12345, "hostLabel": "alpha" },
  ],
  "store": { "type": "s3", "bucket": "<dedicated Test preview bucket>", "region": "<region>" },
}
```

The config requires an allowlist of exact repository, app, trusted numeric
GitHub workflow ID and unique DNS label; reserve all non-preview Access
application audiences, including fixed Test. The signing key is Ed25519 and its
private half never enters the gateway, the CLI package or a PR build. The
control token is generated with at least 256 bits of entropy. The trusted publisher verifies GitHub pull-request and Actions metadata with
its own approved read access. The gateway holds no GitHub token and makes no
GitHub API calls. No cloud write identity or control token is given to PR
build jobs. The control origin must be restricted to a
trusted CI/operations network and serve HTTPS. The separate per-PR Access
applications use exact hosts and the approved QA/company IdP policy. No wildcard
application, bypass rule, public policy or shared audience is permitted.

The gateway verifies Cloudflare Access application tokens from the
`Cf-Access-Jwt-Assertion` header. It pins the configured tenant's
[JWKS endpoint](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/),
requires RS256, the exact audience, the application token type, issuer, expiry,
issued-at and human identity, and refuses missing or invalid tokens. Keys are
refetched after a minute; unknown signing keys fail closed until refresh. A
reserved audience cannot be published, and a per-PR audience is permanently
bound to one host in the private store. Edge Access and protected origin
routing still need to be provisioned and verified by infrastructure owners.

For a shared Test deployment, use a new private bucket, encryption, scoped
IRSA (`OD_PR_PREVIEW_ROLE_ARN` and a projected `AWS_WEB_IDENTITY_TOKEN_FILE`), no public access, no website endpoint, and strongly consistent S3 reads
and conditional writes. The gateway may list and read `records/`, `audiences/`, `graphs/` and
`revocations/`, conditionally put records, audience bindings and immutable
assets, and delete **only** `graphs/`. A separate trusted main lifecycle role
can conditionally create only SHA-specific `revocations/` markers; it cannot
modify or delete graph objects, records, audiences or stable resources. Require an S3 lifecycle on `graphs/`
that removes failed/abandoned uploads (including noncurrent object versions if versioning is enabled) after the maximum preview lifetime (72
hours, plus cleanup margin). Do not lifecycle-delete records or audience
bindings while they can be used for idempotency or prevent replay; define a
retention policy in the trusted control plane. The gateway rejects a preview role equal to either the stable archive `AWS_ROLE_ARN` or the pointer reader `OD_POINTER_DDB_READ_ROLE_ARN`, and rejects a bucket equal to `OD_ASSET_ARCHIVE_BUCKET`. Do not use the stable asset archive or release-pointer bucket/table. Two gateway replicas see the same
record immediately; no replica-local positive authorization cache is used.
For local Compose only, `"store": {"type":"file","directory":"/preview-data"}`
uses a dedicated writable volume and atomic file replacement. It requires a
filesystem with atomic rename and mkdir; a stale lock after a crashed local
writer needs operator inspection. Do not use an independent per-Pod file store.

## Trusted publisher protocol

A protected controller, not PR code, verifies the PR is open and same-repo,
checks that its head is the requested SHA and that the change is frontend-only,
and selects the Test baseline. It runs the approved workflow on `main` via
`workflow_dispatch`, builds the exact PR SHA without exposure to signing or
publication credentials, and composes a complete relocatable graph whose
non-PR dependencies are pinned to the reviewed Test baseline. Build and signing
jobs must be isolated: no execution/import of PR-supplied scripts in the
credentialed publisher. The resulting archive contains relative frontend files
with `index.html`; use relative asset URLs or URLs rooted at the exact SHA
prefix. Do not include source maps, service worker scripts or credentials.

After the build run is completed successfully, the trusted controller obtains
its artifact by immutable artifact ID, verifies the downloaded archive digest
against GitHub, and validates the graph and its size before signing. It reads
back the exact PR host's approved Access application, IdP policy, audience,
and its policy hash. It must ensure that host, Access app ID, policy and audience
are paired; the gateway trusts these signed controller observations, not metadata
supplied by a PR. Per-PR DNS/TLS/Access creation and removal remain the control
plane's responsibility. The gateway verifies the signed receipt, allowlisted source/workflow ID,
issuance and expiry, immutable artifact identity, file hashes and graph hash.
The trusted publisher, not the gateway, verifies the current open PR, successful
main run and artifact digest from GitHub. Expiry or an existing SHA-specific
revocation marker prevents publication.

The input to `od-app preview publish` is an envelope with the shape:

```jsonc
{
  "receipt": { "payload": "<exact UTF-8 JSON receipt>", "signature": "<base64 Ed25519 signature>" },
  "files": { "index.html": "<base64 file content>", "assets/app.js": "<base64 file content>" },
}
```

Receipt payload fields:

| Field                                                        | Meaning                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `environment`                                                | Exact `test` or `gr-a` deployment identity                                                                   |
| `repo`, `app`, `pr`, `sha`                                   | Allowlisted repository/app, numeric PR, full 40-hex PR head                                                  |
| `workflowId`, `run`, `artifact`, `sourceSha`, `artifactHash` | Numeric trusted workflow/run/artifact IDs, exact workflow main commit, SHA-256 archive digest without prefix |
| `host`                                                       | Exact allocated PR hostname under the configured domain                                                      |
| `accessAudience`, `accessAppId`, `accessPolicyHash`          | Exact Access AUD, app UUID and SHA-256 of the approved read-back policy                                      |
| `testBaseDigest`                                             | SHA-256 of the reviewed Test baseline (no environment pointer change)                                        |
| `issuedAt`, `expiresAt`                                      | Unix milliseconds; default 24 hours, at most 72 hours from issuance                                          |
| `files`                                                      | Map of relative file path to lowercase SHA-256 of raw content (maximum 500 files and 16 MiB total)           |
| `graphHash`                                                  | SHA-256 of UTF-8 `JSON.stringify(Object.entries(files).toSorted(([a],[b]) => a < b ? -1 : a === b ? 0 : 1))` |

Sign the exact UTF-8 `payload` bytes with Ed25519, storing the base64 signature
alongside the opaque payload string. The publisher private key must stay in the
trusted control job. No unsigned, fork PR, non-main workflow, mutable artifact
or wrong-host receipt can publish. A successful publish returns the URL, expiry
and audit summary including the PR, SHA, run, artifact, graph, baseline and
Access app/policy identifiers. Preserve the summary in the PR/Kase evidence.

```sh
od-app preview publish --endpoint https://od-pr-control.powerformer.net \
  --repo owner/product --pr 42 --sha "$PR_SHA" --run "$RUN_ID" \
  --artifact preview-envelope.json --token-file "$CONTROL_TOKEN_FILE"
od-app preview status --endpoint https://od-pr-control.powerformer.net \
  --repo owner/product --pr 42 --sha "$PR_SHA" --token-file "$CONTROL_TOKEN_FILE"
od-app preview revoke --endpoint https://od-pr-control.powerformer.net \
  --repo owner/product --pr 42 --sha "$PR_SHA" --token-file "$CONTROL_TOKEN_FILE"
```

The CLI never sends credentials to arbitrary URLs or follows redirects.
When the control origin is protected by an exact-host Access service-auth
policy, provide both `--access-client-id-file` and
`--access-client-secret-file` from the trusted controller's credential store.
The gateway control token remains mandatory and independent. The
same PR and SHA with the same signed graph/Access/base binding returns the
existing URL and original expiry; bytes are not overwritten. A different SHA
requires a new valid receipt and a compare-and-swap of that PR's record.
Conflicts return nonzero; retry status or re-read the current PR before
publishing. Revocation is SHA-specific and idempotent; an old SHA cannot revoke
a replacement or become active again.

## Serving and cleanup

Every document and asset request requires a valid Access assertion, the current
record, matching host and SHA path, unexpired signed receipt, absence of a
revocation marker and matching file hash. A private-store failure denies that
request rather than serving an unverified preview. The
response is private, no-store, noindex, and has a restrictive preview-only CSP;
worker scripts are refused. Maps and paths outside the signed graph are never
served. Preview pages use a distinct host and do not fall through to stable
routes or inherit stable browser storage. No Test or production stable pointer
operation runs on this path. Private store latency must be measured in the Test pilot before wider use.
Revocation checks do not use a positive authorization cache.

The trusted main workflow polls registered same-repository PRs at 37 minutes
past each hour (best effort). It also supports dispatch on main. It reads PR metadata
with the workflow's ephemeral read-only token, never checks out candidate code,
and uses the dedicated Test-only OIDC role only to create immutable
`revocations/<host>/<issued-sha>` markers if a PR closes or its head changes.
It is off by default: only after the Test lifecycle role exists, set
`OD_PR_PREVIEW_REVOCATION_ENABLED=true` and register exact issued pairs in
`OD_PR_PREVIEW_PILOT_RECEIPTS` (JSON array of up to 50 distinct
`{"pr":123,"sha":"<40 lowercase hex>"}` objects). The publisher checks this
registration and active workflow state before signing; keep every issued pair until its cleanup completes.

The next serving or publication request after marker creation is denied.
Schedule cadence, runner queue and execution may delay revocation, and a
transient head change or close/reopen between polls may not be observed. GitHub
disables scheduled workflows in public repos after 60 days of inactivity. A
failed metadata check aborts that poll; the next scheduled or dispatched
check retries.
The signed TTL (24 hours by default) and exact-host Access policy are the
backstop, not a guarantee of instant GitHub-state revocation. Operators can
dispatch the trusted check on main or explicitly revoke the exact SHA through
the control CLI for earlier removal.

The minute sweep CAS-revokes expired/marked records and deletes retired graphs.
Keep current records, audience bindings and revocation markers as tombstones
so repeat publication cannot resurrect the same SHA; never expire current marker
objects. Before enabling, ensure the dedicated bucket has no legacy records
that lack the new signed fields. A future workflow-ID rotation requires a
reviewed record migration. Publication and revocation are separate conditional
writes: publication may finish concurrently with marker creation, but subsequent
serving fails closed. A failed sweep retries.
The trusted controller independently removes associated DNS and Access
resources after close/TTL; bucket lifecycle removes orphaned graph uploads.
Already downloaded code is not remotely revocable; QA must close obsolete tabs.

## Rollout gates

Keep `OD_PR_PREVIEW_CONFIG` unset until the dedicated Test bucket and identity,
trusted publisher, per-PR origin and Access configuration, and protected
origin path have been approved. In particular the platform denies Electron
preview requests and the shell refuses its desktop bridge on reserved preview
hosts, but native desktop must also deny these navigations **before preload**;
user-agent and shell checks are only defense in depth. No live preview host is
permitted until the native navigation policy is confirmed. Do not provision
these routes or identities in production or staging. Initial smoke tests must
exercise two PRs through both replicas, stale SHA, closure, expiry, missing and
wrong audience credentials, asset hashes, stable registry and stable pointer
non-mutation, and desktop/production negative controls. The local tests use
synthetic signatures and source metadata; they are not evidence of a deployed
Access binding. A real Access sign-in and origin protection test is a separate
acceptance gate.

## Initial mock graph build

The main-only `pr-preview-build.yml` workflow accepts a same-repository open
PR, its exact SHA and the reviewed fixed Test baseline digest (with `sha256:` prefix). The first pilot
allows at most 100 changed files, only Markdown documentation and the standalone mock frontend under
`fixtures/pr-preview/`. It copies the two regular graph files at that SHA
without executing candidate code; the graph has no external application
dependencies or service calls. It emits a single immutable artifact with
`graph/` and trusted `provenance.json` metadata. The workflow has no signing,
publication or cloud write credentials. This narrow allowlist is not a general
product build; wider frontend PR composition requires its own reviewed build
and pinned dependency graph.
