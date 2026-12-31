# deploy

## Run the shell and Motion locally

With Docker Engine and Docker Compose v2, run this from the repository root.

```sh
docker compose -f deploy/compose.yaml up -d
```

Open <http://127.0.0.1:8787>. The shell opens Motion Explore. Open a built-in
template to enter the editor. Motion uses dev authentication and the mock model
gateway. The gateway and RustFS endpoint for browser uploads and downloads
bind to loopback. Use `OD_STACK_PORT` (default `8787`) or `OD_STACK_S3_PORT`
(default `9000`) if a port is occupied, then open the updated gateway URL.

The shipped gateway and Motion images run on Linux AMD64. ARM64 hosts need
AMD64 emulation. Allocate at least 8 GiB to the Docker VM for 1080p exports.

```sh
docker compose -f deploy/compose.yaml down
```

Add `-v` to delete the local database, queue, and object storage volumes.

### Image versions and registry

[`compose.yaml`](compose.yaml) pins every image by digest. Its defaults pair the
Motion-enabled gateway from od-platform commit
`6d6d192776d6ecb6f7c623f2e3863f076c7dbd96` with the OpenMotion service images
from `f1f9c3e79289ce0c83101e0c10231e5e69ce23c5`. The default database, queue,
and object store are PostgreSQL 17 Bookworm, Redis 7 Alpine, and RustFS 1.0.6.
For a different release, set `OD_GATEWAY_IMAGE` and the `OPENMOTION_*_IMAGE`
variables to compatible digest-qualified references. Set
`OD_STACK_IMAGE_PLATFORM` if that release targets another architecture.
[`registry.local.json`](registry.local.json) routes Motion requests from the
gateway to the API on the Compose network.

The Motion service definitions follow OpenMotion's
[`deploy/docker-compose.yml`](https://github.com/nexu-io/openmotion/blob/f1f9c3e79289ce0c83101e0c10231e5e69ce23c5/deploy/docker-compose.yml).
Compose `include` would import the upstream services with their source builds and
host port mappings, and `extends` would require an upstream checkout and overrides
for those fields. This file adapts those definitions to run from published digests,
sets the gateway as Motion's public origin, and seeds the catalog from bundled
templates. Review the upstream Compose file when updating the Motion image digests.

## Gateway image

Build the default image from the repository root.

```sh
docker build --tag od-platform-gateway:empty .
```

For a Motion image, build `packages/motion` in OpenMotion and pack it with `npm pack`.
Place the tarball at `.compose/motion.tgz` and the exact build’s
[private package maps](../docs/symbols.md) at `.compose/motion-package-sourcemaps/`
in the Docker build context.

```sh
mkdir -p .compose
cp /path/to/opendesignai-motion.tgz .compose/motion.tgz
cp -r /path/to/openmotion/.artifacts/motion-package-sourcemaps .compose/
docker build --build-arg OD_MOTION_TARBALL=.compose/motion.tgz \
  --tag od-platform-gateway:motion .
```

The Motion image ships with `compose/registry.motion.json` as its default registry.
Mount an environment-specific file at `/app/registry/products.json` with
`products[].serviceUrl` set to the Motion service reachable from the gateway.
To serve a local composed build directly from the gateway, run this from the
repository root and open `http://localhost:8787/motion/explore`.

```sh
OD_SHELL_DIR="$PWD/.compose/dist" OD_REGISTRY_PATH="$PWD/compose/registry.motion.json" \
  node apps/gateway/src/main.ts
```

### Test-only site merge gateway

The manual **Build Test-only site merge gateway** workflow runs on main.
Supply the full lowercase `source` SHA and optionally the exact `branch` name
without `refs/heads/`. Omitting the name restricts discovery to `feat/site-merge-*`.
An explicit name selects a non-main branch in this repository, including a
stacked PR. Exactly one open, non-draft PR must match the branch and tip
before reviews are checked. Two matching PRs block the build even if only one
is approved. A writer must have approved that exact tip. Where GitHub supplies
a review decision, it must also be approved. The workflow rechecks before
publication and registration.
Use letters, digits, dots, underscores, slashes and hyphens within the
128-character image tag limit.

The read-only job builds the remote host without bundling products. A separate
job publishes `test-only-<branch-with-slashes-replaced-by-hyphens>-<sha>` and records the image
digest and SHA-256 of `test-only.json`. The receipt binds the branch, SHA, tag,
digest and Test target. The workflow and builder revision come from main.

Optional `register_orbit` defaults off. It requires a dedicated
`ORBIT_SITE_MERGE_BUILD_TOKEN` in `orbit-test` scoped to registration for
`app_c9df48f012a94294ae96abc09badf1c5` on Test only
(`opengame-gw-sm.open-design.powerformer.net`). Registration verifies the registry manifest
and receipt against the publish job outputs and records the integration ref, SHA and a `test-only` build ID in Orbit. The workflow
does not deploy or change pointers. Keep this application isolated from
production targets and use the existing main workflows for other hosts.

### Shell assets across releases

Gateway images serve the current shell's hashed `/assets/` files locally. Older
immutable assets are fetched from the configured archive when a hashed path is
not in the image. Missing assets return `404` with `Cache-Control: no-store`.
Before replacing or rolling back a gateway, verify that the archive contains
the current, target, and any still-supported releases' asset inventories and that every serving
gateway can read the archive. A rollback to a gateway without archive support
cannot fetch assets from a newer release; a gateway without the bounded queue
can reject parallel archive reads. Do not rely on an image-local history of
older releases.

### gr-a gateway asset archive

At rollout, set the `OD_ASSET_ARCHIVE_MODE` Actions repository variable to
`required`. The main publication then uses the gr-a defaults below. The
corresponding Actions variables can override those values.

| Setting                           | gr-a value                                                              |
| --------------------------------- | ----------------------------------------------------------------------- |
| `OD_ASSET_ARCHIVE_BUCKET`         | `refly-test-od-gateway-assets-186593931982`                             |
| `OD_ASSET_ARCHIVE_REGION`         | `us-east-1`                                                             |
| `OD_ASSET_ARCHIVE_WRITE_ROLE_ARN` | `arn:aws:iam::186593931982:role/refly-test-od-gateway-assets-publisher` |

Verify that a main publication has archived the candidate image's assets
before rolling out the gateway. In Orbit, use the reviewed chart revision and
the `gateway.assetArchive` values from the gr-a overlay. That binds the
`od-gra-gateway` ServiceAccount in `orbit-od-gra-7814669a` to the reader role
`arn:aws:iam::186593931982:role/refly-test-od-gateway-assets-reader` and exposes
the bucket, region, and pinned release digest to the gateway. Recheck the exact
namespace before rollout if the lane has been recreated.
[gr-a chart changes](https://code.powerformer.net/infra/apps/pulls/1666)

The archive reader has per-gateway-process runtime limits (environment variables
on the gateway, not publication settings). Defaults apply when unset:

| Environment variable                | Default | Valid range | Meaning                                               |
| ----------------------------------- | ------: | ----------: | ----------------------------------------------------- |
| `OD_ASSET_ARCHIVE_CONCURRENCY`      |      16 |       1–256 | Simultaneous S3 reads, including body streaming       |
| `OD_ASSET_ARCHIVE_QUEUE_LIMIT`      |      64 |      0–1024 | Waiting HTTP requests (0 disables waiting for a slot) |
| `OD_ASSET_ARCHIVE_QUEUE_TIMEOUT_MS` |   10000 |     1–60000 | Longest time waiting for a slot                       |
| `OD_ASSET_ARCHIVE_READ_TIMEOUT_MS`  |    5000 |     1–60000 | Read deadline from slot admission through streaming   |

All values must be decimal integers; invalid settings prevent startup when the
archive is enabled. Local assets bypass these limits. A FIFO queue
allows a cold module graph (including the 40+ parallel-miss regression target for D8) to use multiple waves of the existing 16 S3 read slots
without increasing S3 concurrency. The queue has capacity for several such
waves; 10 seconds of queue waiting plus the existing 5-second read budget
keeps the default total below the 25-second gateway shutdown timeout. The
S3 connection timeout remains 1 second; SDK retries remain disabled.

Requests for the same immutable key share a queued or pre-header S3 read,
including GET/HEAD. A joining request inherits that read's queue/read deadline.
After headers arrive, late requests use a new read; there is no persistent
in-memory asset cache. Streaming uses bounded backpressure rather than buffering
whole assets; a slow shared reader can delay its peers until the read deadline.
A disconnected reader is removed without cancelling other readers. In addition
to the queue limit, at most concurrency + queue limit HTTP readers can be
admitted at once, including duplicates (80 by default).

A full queue/admission budget or queue/read timeout before response headers
returns **503** with `Cache-Control: no-store`. A deadline after headers aborts
the body rather than changing an already-sent status. Archive miss and denial
remain 404/no-store. The `od.gateway.asset_archive` metric logs one terminal
outcome per HTTP reader: `saturated` for rejected admission, `queue_timeout` for
expired waiting, `timeout` for read deadlines, and the existing hit, miss,
error and abort outcomes. A successful shared read therefore counts each
successful HTTP reader, not just the S3 GET. Each terminal log also carries
these fields (no separate admission or flight logs, and no asset keys):

| Field            | Meaning                                                                                                                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enqueued`       | True if this HTTP request entered the wait queue, including a join to an already queued flight. False for immediate admission, pre-header joins to active flights and admission rejections.                                             |
| `wait_ms`        | Per-request elapsed queue time in milliseconds (monotonic clock), until slot admission, queue timeout or queued cancellation; zero for requests that did not wait. Does not include S3 or body transfer time.                           |
| `active`         | Active read slots sampled immediately after this request's admission decision (including its own newly started slot, if any). An admission rejection samples the unchanged count.                                                       |
| `queue_depth`    | Waiting HTTP readers at the same sample, including this request if enqueued; duplicates count individually.                                                                                                                             |
| `flight_started` | True on exactly one reader per admitted GetObject invocation, even if the invocation fails or that reader later aborts. For a queued flight, attribution goes to its first remaining reader at dispatch, not a reader who already left. |
| `coalesced`      | True on each non-owner reader sharing a started GetObject invocation. Readers who leave a queued flight before dispatch (or whose queued flight expires) count neither a flight nor a coalesced read.                                   |

These samples are per gateway process, not fleet-wide gauges. For a completed
probe window against one pod, extract the new revision's archive JSON log
lines (including failures and aborts) into `archive.jsonl`. Sum true flags for
counts, take maxima of the occupancy samples, and calculate wait percentiles
only from enqueued readers. For example, using nearest-rank percentiles:

```sh
jq -s '
  map(select(.metric == "od.gateway.asset_archive" and has("flight_started"))) as $r
  | ($r | map(select(.enqueued) | .wait_ms) | sort) as $w
  | {
      requests: ($r | length),
      enqueued: ($w | length),
      wait_p50_ms: ($w | if length == 0 then null else .[(length * 0.50 | ceil) - 1] end),
      wait_p95_ms: ($w | if length == 0 then null else .[(length * 0.95 | ceil) - 1] end),
      active_peak_sample: ($r | map(.active) | max),
      queue_peak_sample: ($r | map(.queue_depth) | max),
      flights: ($r | map(select(.flight_started)) | length),
      coalesced: ($r | map(select(.coalesced)) | length)
    }
' archive.jsonl
```

Waits include queue timeouts and queued cancellations; filter on
`flight_started or coalesced` to measure only waits that reached S3 admission.
A flight is an SDK GetObject invocation, not a count of successful S3
responses or wire attempts. Counts and samples arrive at HTTP-request
completion, not in real time: let all probe readers settle before counting,
and do not infer the occupancy of other pods, or of requests whose terminal
logs were lost. The hit `Server-Timing: odAssetArchive;desc="hit"` is unchanged;
local asset hits still produce no archive logs.

### Release inventory and consistency exercise

Every gateway image contains `/app/release-manifest.json`. It inventories the
current shell's immutable asset keys and full SHA-256 hashes, index and document
startup metadata, packaged Motion revision (when supplied), package version
and tarball hash, and the contracts and shell SDK versions and API snapshot hashes.
`shellSdk.npmSource` identifies the actual workspace package used to build the shell,
not a claim that its contents were installed from npm. `contractReport` is the SHA-256
of the embedded `contractReportEvidence` JSON: the published npm tarball identities,
built declaration and schema hashes, exports and snapshot hashes of both shared packages,
and their compatibility results. Inventory generation fails if the published API check fails.
This is API compatibility evidence, not a Motion TCK report or an activation decision.
Older assets are available
through their archived inventories, not bundled into a newer image. The file is outside the
served shell directory.

The image digest is assigned after the image is built. The archive step verifies
the extracted assets against the inventory, uploads them conditionally, and then
writes the inventory with `releaseId` at
`assets/.od-releases/<image-digest>/manifest.json`, using the same write-once
policy. The existing archive role can write this key. Its presence records a
completed archive for that digest. The deployment sets `OD_RELEASE_DIGEST`
from the image reference. The gateway emits that same digest in the
`x-od-release` response header and the shell document's `od-release` meta.
Independent Motion artifacts continue to use their `release.json` version and
host metadata from [Motion releases](../docs/motion-release.md); those identify
product and shared-host content within a gateway release.

Run `bash e2e/release-consistency/run.sh` with Docker, AWS CLI v2, jq,
the repository's Node/pnpm versions and Playwright Chromium installed. CI
executes the same command. It builds two complete gateway images locally,
changes real lazily loaded locale resources between builds, publishes their
asset graphs to a disposable LocalStack bucket and replaces two replicas
behind one loopback entry. The test verifies byte hashes through both
replicas, cross-release imports without a forced refresh, release mismatch
recovery on the next shell navigation after a real gateway API response,
rollback, and an explicit refresh after simulated expiry. No external product services are needed.

To include the pinned Motion package in the two images, supply
`OD_RELEASE_TEST_MOTION_TARBALL` and `OD_RELEASE_TEST_MOTION_SOURCE`.
Keep the exact private package maps next to the tarball in `motion-package-sourcemaps/`
or set `OD_RELEASE_TEST_MOTION_PACKAGE_MAPS` to that private directory.
The browser exercise uses an empty local registry to isolate shell releases.
Motion API deployments can separately identify their own backend revision
with a product-specific header such as `x-od-motion-release`; the gateway
reserves `x-od-release` for its own image digest.

### gr-a gateway registration

Explicitly opt into registration in a composed main build. The registration job
requires `OD_ASSET_ARCHIVE_MODE=required`, successful publication and smoke,
and an archive completion output matching the published image digest. A
default manual dispatch builds and archives without registering in Orbit.

```sh
gh workflow run publish-gateway-image.yml --ref main \
  -f compose_motion=true -f register_orbit=true
```

Before syncing an exact Orbit release ID, read the current healthy observation
and verify the archive completion manifest for the current and candidate image
digests, the reader configuration on the target, and archived asset availability.
Run gr-a gateway syncs sequentially and verify the observed digest and health
after each sync. The same archive checks apply to a rollback; do not roll back
to an image without compatible archive support when newer documents are still live.

### Test-only DynamoDB release pointer

The independent Motion import-map delivery path can read the schema-2 pointer
from the regional table provisioned in infra/cloud's Test stack. This does not
install App artifacts, turn on candidate traffic, or change the default B4
deployment. Keep the switch off until the compatible local immutable artifact
store, host fingerprints, projected identity and network paths are verified.

| Setting                           | Meaning                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `OD_POINTER_DDB_ENABLED`          | `0` (default) or `1`. Test only.                                                                                 |
| `OD_POINTER_DDB_TABLE`            | `refly-test-od-release-pointers`                                                                                 |
| `OD_POINTER_DDB_REGION`           | `us-east-1`                                                                                                      |
| `OD_POINTER_DDB_READ_ROLE_ARN`    | Dedicated Test pointer reader role (not the archive role).                                                       |
| `OD_DEPLOYMENT_ENV`               | Must be `test` when enabled.                                                                                     |
| `OD_MOTION_STORE`, `OD_SHELL_DIR` | Installed immutable release files and compatible shell; the registry must enable `motionDelivery: "import-map"`. |

On EKS, use the fixed Test `openmotion/od-platform-gateway` service account.
The DynamoDB client assumes the dedicated reader role with the existing
`AWS_WEB_IDENTITY_TOKEN_FILE` projected for STS. The S3 client continues to
use its own archive reader role. Permit HTTPS egress to the regional STS and
DynamoDB endpoints. For a local Test-only read integration, omit the role ARN
and projected token settings and use an explicit authorized `AWS_PROFILE`.
The profile is resolved explicitly without the default ECS/EC2 credential
fallback; a configured archive role cannot double as the pointer reader.

The document path refreshes on demand, at most once per two seconds per
process, coalescing simultaneous reads. It uses a strongly consistent GetItem
on `test#motion / current`, not the audit history or a cached file pointer.
Stable and kill-selected fallback are the only eligible graphs; candidates
are never selected even at weight 100. The latest compatible graph (including
B4) remains available in memory on read failure. A cold failure or a valid
new generation whose selected graph cannot be validated returns a non-cacheable 503. Once the latter is observed, the previous graph is no longer considered
safe. Generation regressions cannot replace the last validated graph.
The import map applies to the whole shell document (including later SPA
navigation), so without a safe selection the shell document fails closed,
while API and immutable asset endpoints continue normally.
There is no guarantee of observing a kill during a storage/STS partition;
measure propagation and implement candidate lease/fallback before enabling
candidate routing. A process restart loses its in-memory last-known graph.

The existing release CLI can target the real table with `--table`,
`--region`, `--environment test` and the authorized publisher identity, using
generation CAS and transactional audit append. Run `status` for management
reads; the gateway does not need Query or any write permission. Never
bootstrap by copying a mutable pointer into the shell asset archive.

For production, provision a separate table and dedicated roles only after
Test verification, external audit delivery and the approval/activation gate;
review network access, PITR restore, deletion protection and rollout recovery.
No production table or runtime enablement is included here.

### Gateway HTTP observation

The gateway emits one privacy-minimized completion event per admitted HTTP request
in `OD_DEPLOYMENT_ENV=test`. Classifier version 1 gives priority to known health-probe
signatures on health endpoints, MCP endpoint intent, `OpenDesign-CLI|Skill/<major.minor>`
on API routes, known crawler signatures, browser Fetch Metadata, then program UAs on
API routes. Browser metadata is compatible with a known crawler signature. All are heuristic, not verified client identities. Untrusted
`X-OD-Client-Type` and `X-OD-Client-Family` are bounded claims only; they never promote
the classification or control authentication. A Skill using MCP is counted as MCP.
Unknown/auth/identity coverage is explicit; no raw UA, IP, path, query or cookie values.
The gateway generates a per-request `X-OD-Request-Id` for correlation at the origin,
not a visitor identifier or a new request count for cache hits.

The platform gateway team owns the permanent deployment setting
`OD_PROD_HTTP_OBSERVATION`. Only the exact pair `OD_DEPLOYMENT_ENV=prod` and
`OD_PROD_HTTP_OBSERVATION=1` enables production observation. Leave the switch unset
until separate approval. Remove it and restart to disable. Other environments
besides fixed Test and opted-in production ignore the metrics port and emit no
completion events. The production observer generates a fresh request ID, replaces
incoming IDs on proxy requests and echoes it on responses. It keeps authentication
unknown and cannot activate Test session verification, consent or traffic drills.

The v1 `http_request_completed` JSON line on stdout retains the existing fields and
adds `surface`, `backend` and `route_group`. A surface describes the requested studio
or product. The backend identifies the proxy destination, including failed attempts,
or `gateway` for locally handled requests. For example, a legacy Game page can use
Motion as its backend. Shared MCP traffic has surface `other` until the gateway can
verify a product. MCP takes precedence over SSE. Other upstream event streams use
`stream`. Client classes include health probes, CLI and tools. No class proves
identity or eligibility.

Set `OD_METRICS_PORT` to a decimal port distinct from `PORT` for `GET /metrics`.
An invalid or unavailable port leaves HTTP serving and logs running. Fixed Test
is configured to scrape port 8080 separately from the gateway Service. Production defaults
to `127.0.0.1`. Preserve the existing `od_http_*` views. The additional
`od_ops_http_requests_total` counter and `od_ops_http_duration_seconds` histogram
use only surface, backend, route_group, outcome and status_class. Sum within one
view. A client abort or stream error can follow a 2xx response. An abort before
headers has null status and class `none`.

#### Infrastructure handoff

- Keep the Test chart switch scoped to Test. For approved production, set
  `OD_PROD_OPS_POD_IP` from `status.podIP` to bind only the two `od_ops_http_*` families
  on that IPv4 address. Missing, invalid or wildcard input retains loopback.
  Require a Prometheus-only NetworkPolicy before activation. Restrict collection and
  forwarding to authorized workloads. Keep the port out of Services and ingress.
- Allowlist gateway completion lines in Alloy for restricted Loki storage. Bind
  deployment, service, instance and region from trusted target metadata. Reject
  mismatches. Keep request IDs and release digests out of index and metric labels.
- Verify each replica independently with a synthetic request, its matching log and
  a counter and histogram increment. Check denied public scrapes and alert on
  missing targets or absent logs. Reconcile admission with completions allowing
  for in-flight requests and counter resets. Direct product traffic bypassing this
  gateway needs its own collection.

### Game fixture (fixed Test or isolated staging)

Register the optional named destination `links.gameTestFixture: /game/app` in the
Test or isolated staging registry. The destination is absent by default and only activates the fixture
when `OD_DEPLOYMENT_ENV=test` or `OD_DEPLOYMENT_ENV=staging`. It requires an enabled Motion and shell directory,
and refuses to replace any registered Game. The normal registry file and Motion
service, session cookie, and release pointer are unchanged.

When enabled, the gateway adds the Game fixture to the public registry and points
home to `/studios/game`. Keep the exact old marker during a rolling update.
The new gateway also recognizes `/studios/game` as the marker. Before restoring
an older gateway, restore the old marker and verify it on every replica first.
The fixture module is served only by the opted-in gateway at
`/__od/game-fixture/v1/app.mjs` with no-store and is not a public shell asset.
The fixture's API health response is synthetic; all other Game API and auth requests
return 404 without an upstream call. The fixture reads only shell session state and
capability availability; it does not sign in, persist data, or submit analytics.

For fixed Test, set the named destination in the existing Test-only registry configuration
after the release has passed its normal gates. Verify both replicas use the same
image and opt-in, then check the registry, canonical route, and legacy Motion
bookmarks in a browser. Remove the opt-in before registering a real Game service.

### Isolated staging App delivery

Keep `OD_DEPLOYMENT_ENV=staging` and the fixture/pointer switches off outside the
approved rehearsal window. Motion is bundled B4 and its upstream must be the
isolated namespace stub `http://od-staging-motion-stub.od-platform-staging.svc.cluster.local`.
Game can be registered for App delivery only with the exact Game stub
`http://od-staging-game-stub.od-platform-staging.svc.cluster.local`; the P1 fixture
marker must be absent. Local file stores, local AWS profiles and any Test/prod
service, table or asset archive are not staging fallbacks.

For P2, use `OD_POINTER_DDB_ENABLED=1`, `OD_POINTER_DDB_TABLE=refly-staging-od-release-pointers`,
`OD_POINTER_DDB_REGION=us-east-1`, `OD_POINTER_DDB_READ_ROLE_ARN=arn:aws:iam::186593931982:role/refly-staging-od-release-pointers-reader`,
`OD_APP_ARCHIVE_PREFIX=app-releases/staging/`, `OD_ASSET_ARCHIVE_BUCKET=refly-staging-od-gateway-assets-186593931982`,
`OD_ASSET_ARCHIVE_REGION=us-east-1` and the distinct
`AWS_ROLE_ARN=arn:aws:iam::186593931982:role/refly-staging-od-gateway-assets-fixed-reader`.
Both readers require the projected web identity token. Game uses the existing
bounded five-second lease and immutable graph URLs; an invalid or unavailable
selected graph cannot fall back to the packaged product. Management CLI staging
scope is Game only, exact regional table and dedicated publisher temporary role
session (no local AWS profile). Staging metadata binds the graph to its actual
remote host fingerprint; install local validation copies with `--environment staging`.

The separate manual `publish-staging-release.yml` workflow is disabled unless
the main-branch dispatch selects `publish: true` and repository variable
`OD_STAGING_PUBLISH_ENABLED=true` is deliberately configured. Its protected
GitHub environment `od-staging-publish` must approve the exact staging
publisher role OIDC subject
`repo:nexu-io@263625318/od-platform@1482228800:environment:od-staging-publish`. It builds the pinned Motion package and a
remote-capable immutable gateway image, verifies the shared host files from the
image, re-archives the checked Motion files and two distinct synthetic Game
graphs, and records their source and SHA inventory. Graph metadata is written
last, conditional on object absence; existing objects must match exact bytes.
It uses neither the Test archive nor the real Game build pipeline and does not
write pointers or deploy. The optional `register_orbit` request requires a
dedicated staging Orbit application ID and build-only token configured in
`od-staging-publish`; the known Test/Prod/gr-a targets are rejected. Keep the
repository variable disabled and do not configure or dispatch until the owner
approves the staging publishing environment and target. Activation and sync are
separate gates.
