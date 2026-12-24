# Production Game and Motion delivery

This is a proposed infrastructure contract. Delivery defaults off. No resources,
deployment values, registrations or traffic changes are provisioned here. Each
production write and rollout requires separate owner and company approval.
The platform team owns this permanent deployment setting.

## Infrastructure review checklist

Use account `186593931982` in `us-east-1`. Confirm each grant before enabling
the reader. Keep Test, staging, previews, Design and pilot signers out of every
trust policy. Use temporary sessions and a separate role for each operation.

- [ ] Reserve `s3://refly-prod-od-app-releases-186593931982/app-releases/prod/{game,motion}/<version>/`.
      Each version contains `release.json` and `files/<relative-path>`.
      Require conditional create with `If-None-Match: *`, SHA-256 checksums and
      retention of all versions. Deny overwrite and delete. Keep existing shell
      asset grants separate.
- [ ] Grant `refly-prod-od-app-releases-reader` only
      `s3:GetObject` on the two product prefixes. Keep
      `refly-prod-od-gateway-assets-fixed-reader` scoped to shell assets. Each
      `refly-prod-od-<app>-artifact-publisher` gets conditional `s3:PutObject`
      and `s3:GetObject` on its own prefix. No bucket listing is required.
- [ ] Provision `refly-prod-od-release-pointers` with string partition key
      `pk` and string sort key `sk`. Limit leading keys to `prod#game` and
      `prod#motion`. Each partition has `current` and append-only
      `audit#<16-digit-generation>` items. Enable backups.
- [ ] Grant `refly-prod-od-release-pointers-reader` only `dynamodb:GetItem`.
      The gateway reads current items consistently. Bind the three reader roles
      to the gateway's projected web identity. Grant
      `refly-prod-od-release-pointers-status` only `GetItem` and `Query`.
- [ ] Grant `refly-prod-od-<app>-pointer-publisher` readback on that product's
      S3 prefix and DynamoDB `GetItem`, `Query` and transactional `PutItem`
      on that product's partition. Restrict puts to transactions. The CLI
      atomically checks the current generation and creates a new audit item.
- [ ] Project distinct production Ed25519 public keys as read-only SPKI PEM
      files at `/var/run/od-production/game.pub` and
      `/var/run/od-production/motion.pub` on the gateway and release runner.
      Keep private keys in the approved build signing service. Review the
      repository, product commit and builder provenance before signing.
      Each file accepts one or more complete Ed25519 SPKI PEM blocks. Add the
      new key alongside the old one on all readers and release runners before
      changing signers. Any listed key can verify a signature. Malformed blocks
      or other algorithms invalidate the file. Retain every key needed to serve
      older assets and verify rollback releases.

## Build the host from a reviewed platform commit

In **Publish gateway image**, manually select `main` and set only
`production_host=true`. Turn off `compose_motion`, OGSD,
remote Test, fixed Test registration, Orbit registration and bootstrap.
Mixed modes fail before publication. A push to main never selects this job.

The read-only build packages a clean archive of the dispatched commit.
A separate publisher verifies the archive SHA-256, runtime image ID and main
tip. It pushes only `ghcr.io/nexu-io/od-platform-gateway:prod-host-<sha>-<run>-<attempt>`,
pulls the digest back, checks the shared files and verifies the GitHub build
provenance against `production-gateway.yml` and the exact main commit.
Keep the `production-receipt-<run>-<attempt>` artifact with the approval evidence.
Its `receipt.json` records the image digest, source SHA, host descriptor SHA-256,
fingerprint, shared file hashes and the reviewed Motion pin. The pin is reference
data only. Both products load remotely. This workflow has no cloud archive,
registration or deployment step.

For local verification use a clean archive of the approved full commit on main. This local build
does not push or register an image. The production build creates shared
modules from the locked shell dependencies with no bundled product. It verifies
`.od-motion-host.json` against the actual asset bytes and private symbol receipt.
The ordinary main workflow still requires that file to be absent.

```sh
set -eu
revision=$(git rev-parse --verify "${APPROVED_PLATFORM_SHA}^{commit}")
test "$revision" = "$APPROVED_PLATFORM_SHA"
git merge-base --is-ancestor "$revision" origin/main
out=$(mktemp -d "$TMPDIR/od-host.XXXXXXXX")
git archive "$revision" > "$out/source.tar"
docker buildx build --platform linux/amd64 --target runtime \
  --build-arg OD_PROD_REMOTE_HOST=1 --build-arg "OD_PLATFORM_SOURCE=$revision" \
  --label "org.opencontainers.image.revision=$revision" \
  --metadata-file "$out/build.json" --output "type=docker,dest=$out/image.tar" \
  - < "$out/source.tar"
```

Keep the source revision, build metadata, image digest and host fingerprint
together. Extract `/app/shell` from that exact image for activation. Use the
deployed manifest digest for `OD_RELEASE_DIGEST` and `--x-od-release`.
The CLI and gateway encode it losslessly as `prod-sha256-<hex>` in the schema
2 rollout ID, including in audit entries. Status reports the HTTP digest form.

## Build the dedicated production Studio gateway

Use **Publish gateway image** on `main` after the dedicated Studio runtime
([#438](https://github.com/nexu-io/od-platform/pull/438)) and this workflow
are both on the reviewed main commit. Use the standalone main port of the runtime.
A feature branch SHA cannot be published here.
Confirm the approved 40-character lowercase SHA is still the main tip and that
the approval covers publishing the Studio image. Do not substitute the current tip
automatically if it changes.

After approval, set `APPROVED_PLATFORM_SHA` to that exact commit and run:

```sh
gh workflow run publish-gateway-image.yml --repo nexu-io/od-platform --ref main \
  -f studio_source="${APPROVED_PLATFORM_SHA:?}" -f compose_motion=false \
  -f production_host=false -f ogsd_game_host=false -f test_remote_host=false \
  -f register_orbit=false -f register_fixed_test=false -f bootstrap_fixed_test=false
```

All manual switches default off. Main pushes still compose Motion. For a
manual composed image select `compose_motion=true` explicitly. An empty
`studio_source` with all switches off selects the ordinary standalone image.
A nonempty `studio_source` requires a merged main PR with approval on its final
head and no outstanding change request. The read-only review job precedes
`production-studio`. Production build authorization is a separate operator check.
The workflow rejects mixed modes and
mismatched revisions. Before building it checks for the Studio Dockerfile
argument. It builds the `runtime` target for `linux/amd64` with
`OD_PROD_REMOTE_HOST=1`, `OD_STUDIO_GATEWAY=1` and `OD_PLATFORM_SOURCE=<sha>`.
The build checks the compiled gateway for the production verifier and rejects
the Test bundle. The publisher rechecks the main tip, verifies the archive and
runtime ID, Linux/amd64 image metadata, Studio label and revision, and pushes only
`ghcr.io/nexu-io/od-platform-gateway:prod-studio-<sha>-<run>-<attempt>`.
It pulls the digest, checks the shared files, and verifies build provenance
for this exact run and attempt.
No signing key or Orbit credentials are required.

Keep the successful `production-studio / build` and `production-studio / publish`
run, the digest in the summary and `studio-receipt-<run>-<attempt>/receipt.json`.
Discard results from incomplete runs. For a separately approved registration:

1. Match the dispatch SHA, run, attempt and tag to the receipt. Verify the digest
   against the tag and the GitHub attestation for `production-gateway.yml` at
   that main SHA and the original run attempt. Use the immutable
   `release.artifact.uri` ending in `@sha256:…`.
2. Confirm that `destination` is `od-platform-gateway-studio` and resolve its
   dedicated production Orbit application ID with the platform owner. Stop if it
   is absent, shared, or targets another release. Verify its registration and
   deployment policies before proceeding.
3. The receipt's `release` object contains `sourceRef`, `sourceSha`, `buildId`,
   `buildUrl` and the container `artifact`. The separate registration owner adds
   the verified `appId` after approval. This workflow never contacts Orbit or
   deploys. Never pass this receipt to **Register production gateway host**,
   Cover, fixed Test or the sm Test registration path.

## Reader configuration

Leave `OD_PROD_APP_DELIVERY` unset or `0` for existing deployments.
Enabling requires all of the following.

| Setting                                            | Required value                                         |
| -------------------------------------------------- | ------------------------------------------------------ |
| `OD_PROD_APP_DELIVERY`, `OD_POINTER_DDB_ENABLED`   | `1` for both                                           |
| `OD_DEPLOYMENT_ENV`                                | `prod`                                                 |
| `OD_RELEASE_DIGEST`                                | `sha256:<64 lowercase hex digits>`                     |
| `OD_ASSET_ARCHIVE_REGION`, `OD_POINTER_DDB_REGION` | `us-east-1`                                            |
| `OD_ASSET_ARCHIVE_BUCKET`                          | `refly-prod-od-gateway-assets-186593931982`            |
| `OD_APP_ARCHIVE_PREFIX`                            | `app-releases/prod/`                                   |
| `OD_POINTER_DDB_TABLE`                             | `refly-prod-od-release-pointers`                       |
| `AWS_ROLE_ARN`, `OD_POINTER_DDB_READ_ROLE_ARN`     | Exact shell and pointer reader ARNs from the checklist |
| `AWS_WEB_IDENTITY_TOKEN_FILE`                      | Absolute projected token path                          |

The gateway uses `AWS_ROLE_ARN` for shell assets. With delivery enabled it uses
the same projected token to assume `refly-prod-od-app-releases-reader` directly
for product objects in `refly-prod-od-app-releases-186593931982`. Keep the shell
bucket and default role unchanged. A failed product read never retries against
the shell bucket. The release CLI uses the product bucket for writes and readback.

Supply the reviewed registry with enabled services, `motionDelivery: "import-map"`
for Motion and `appDelivery: ["game"]` for Game. Omit local stores, AWS profiles,
fixture settings, Test partitions, Game pilot signing and traffic drills.

## Product release contract

For each production build, use the schema 1 graph from the product commit.
Include `environment: "prod"` and the image's `hostFingerprint` in the body
before computing `version` as the lowercase SHA-256 of UTF-8
`JSON.stringify(body)`. Sign the exact UTF-8 string
`od-platform:prod:<app>:<version>` without a newline. Store
`{"release":{...body,"version":"..."},"signature":"..."}` in `release.json`
with a standard padded base64 signature. Preserve JSON property order.
The file inventory binds every asset. The gateway checks S3 checksums before
streaming assets. Missing signatures, incompatible graphs and image mismatches
make the affected product unavailable.

Run the following local checks with the projected public keys and signed
artifact directories. Repeat for each app and archive both versions on first use.

```sh
cli=scripts/releases/production-release.ts
node "$cli" archive --environment prod --app "$app" --artifact "$candidate" --dry-run
node "$cli" activate --environment prod --app "$app" --dry-run --weight 0 --snapshot "$snapshot" \
  --previous "$previous" --candidate "$candidate" --expect-generation "$generation" \
  --host "$shell" --registry "$registry" --x-od-release "$image_digest" \
  --actor "$actor" --reason "$reason"
```

Dry runs perform local checks only. The separate read-only command
`node scripts/releases/production-release.ts status --environment prod --app game`
requires the status role and contacts AWS. Use `motion` for the other partition.
Only after approval may a writer replace `--dry-run` with
`--write-production --approval <reference>`. Archive verifies every uploaded
or pre-existing object and writes the descriptor last. Both readback steps
require the stored S3 SHA-256 checksum and the hash of the downloaded bytes
to match the signed inventory. Activation reads back
both complete archives before CAS. Use generation 0 only for an empty partition.
On conflict inspect status and review the new state before retrying.

## Manual percentage rollout

Save a fresh status JSON as `$snapshot` for every dry run against a populated
partition. For generation zero only, the dry run can omit the snapshot.
Remove the snapshot argument for a write. The publisher rereads the live
pointer and its audit, verifies both signed archives and performs a single
generation-conditional transaction. Use a separate approval for each action.
Never retry on a conflict or an uncertain result without new status and review.

- `activate --weight 0` stages a **new** signed pair. The previously active
  graph remains stable and emergency fallback. Change pairs only at 0 or 100.
  The first pair needs explicit approval for **both** graphs, since stable
  serves all visitors immediately. Product activation without a weight fails.
- `step --weight N` retains the exact stable and candidate, host, image and
  kill state. The proposed ladder in `registry/production-release.ts` is
  0, 1, 5, 25, 50, 100. Move one position up or down, or use `step --weight 0`
  from any positive weight for a one-write rollback, including from 100.
  Keep the original artifact order for rollback. Both signed archives must
  still pass readback before a rollback can commit. No repeated weights, jumps,
  rule overrides or host transitions are allowed. A killed pair cannot ramp.
- Use a reviewed code change to configure the ladder. Keep 0 and 100 as
  endpoints and agree on every intermediate percentage across readers and
  writers. Keep every current weight valid during a configuration change. Replace all old publishers before staging. Older publishers can
  still attempt direct full activation and older gateways reject partial or
  zero weights. Verify both launch and rollback images first.

For example, dry-run the first step from zero with a fresh status snapshot
and the same signed artifact directories as activation.

```sh
node "$cli" step --environment prod --app "$app" --dry-run --snapshot "$snapshot" \
  --previous "$previous" --candidate "$candidate" --expect-generation "$generation" \
  --host "$shell" --registry "$registry" --x-od-release "$image_digest" \
  --actor "$actor" --reason "$reason" --weight 1
```

After each approved change, check status for generation G+1, `weight`, the
expected pair, kill and image. Match the last audit row's generation,
`state.weight`, approval, source, actor and reason. Verify fresh documents
on both Ready Pods and confirm the expected stable and candidate versions
before another promotion. Existing documents keep their immutable URLs.
A reduction takes effect as each gateway refreshes its leased pointer.
This path schedules no changes and does not enable [guard](release-guard.md) enforcement.

### Per-operation exception for long prompts

The [long-prompt flow](rollout.md) groups each click by its operation ID. It can enter
the 20% cohort without statistics consent. Analytics still requires consent. With DNT
or GPC the caller omits the group ID. Explicit lists still apply, and full rollout
allows entry. Gateway account routing below is unchanged.

### Audience and launch prerequisite

At zero or on kill, serve stable. At 100 without kill, retain unconditional
candidate delivery, including anonymous visitors and privacy opt-outs.
These cases skip account lookup. At intermediate weights both signed graphs
must validate. Production requires empty rules.

The platform team owns `OD_ACCOUNT_ROLLOUT`, a persistent gateway startup
setting. Leave it unset or set it to `0` to preserve the existing policy.
The executable then has no production audience resolver, so all intermediate
weights serve stable. The separately injected `productionAudience` interface
still requires verified statistics consent. Set `OD_ACCOUNT_ROLLOUT=1` only on
the configured production delivery site or its isolated Test rehearsal.
It applies to each enabled mount, with independent product weights.

**Privacy review for production is outstanding.** Account routing has a
separate purpose from [statistics consent](statistics-consent.md). It grants
no consent and enables no analytics, targeting rules or cohort reporting.
Obtain privacy approval for this use of login data, measure both services'
latency and capacity and complete the two-replica rehearsal before enabling
it in production. Owner and company approvals are still required per action.

For a new HTML GET with `Sec-Fetch-Dest: document`, the gateway checks the
mounted product's session once against that product's fixed `/auth/me`.
It forwards the corresponding session and optional OIDC intent only.
It requires authenticated OIDC session-cookie identity, a unique active
workspace with external ID and canonical `user.appUserId`. It ignores client
identity claims. A pending sign-in transaction, competing sessions, repeated
Cookie headers or session names, logout, missing identity, DNT/GPC, failed
verification, saturation or timeout leaves the visitor on stable. The
gateway allows up to 32 simultaneous lookups per product per replica with
a 1.5 second deadline and no retry. Each new document checks the current
account afresh, including after a switch. The gateway neither caches nor
logs the account ID and sends no ID or bucket to the browser or telemetry.

Use the [existing bucket](motion-release.md) over the UTF-8 JSON array
`[rolloutId, "account", appUserId]`. The first four SHA-256 bytes as an
unsigned big-endian integer must be below `weight / 100 * 2^32`. The same
rollout ID and account give the same bucket across products, replicas,
devices and generations. Percentages describe eligible accounts. Observed
traffic can differ. A rollback to zero stops new lookups on each replica
when it observes that generation. Disabling the resolver cannot undo 100%.

### Two-replica Test rehearsal

1. Use an approved, synthetic-only window on the [isolated Test mounts](test-app-release.md#test-motion-archive-rehearsal).
   Keep both Pods on the same image digest, registry, proxy chain, startup
   settings and host fingerprint. Start with empty rules and weight zero
   on both dedicated Test partitions. Use two compatible archived versions
   per product. Keep the other product fixed throughout each exercise.
2. With `OD_ACCOUNT_ROLLOUT=1`, use a fixed Test rollout ID and synthetic
   sessions whose verified IDs give known fractions below 5%, between 5%
   and 25%, and above 50%. Compute them privately using the formula above.
   Retain only sample labels. Keep IDs and cookies out of evidence.
3. For each approved Test change use the Test publisher's `set-pointer` with
   the latest generation, unchanged pair, rollout ID, empty rules and stable
   as emergency fallback. Confirm the next generation and audit before
   sampling. Step 0 → 1 → 5 → 25 → 50 → 25 → 5 → 0. Separately verify
   100 and kill in isolation and finish at zero. Stop on conflict.
4. Through the trusted Test ingress, alternate each session between Pods
   A and B on fresh GETs for `/motion` or `/studios/game` with `Accept: text/html`
   and `Sec-Fetch-Dest: document`. Check HTTP 200, `X-OD-Release`, no-store
   and the expected `version` and `generation` in `od-motion-release` or
   `od-game-release`. Wait for both Pods to converge before advancing.
   Check anonymous, signed-out, switched, duplicate-cookie and DNT/GPC
   requests. Verify that zero and kill stop extra lookups, that old module
   URLs still work and that the other product's generation is unchanged.

## Shared gateway rotation and rollback

For the December 21 launch, verify that both the launch and rollback images
understand `gameHost` and `motionHost` before admitting traffic. Upgrade every
tool that reads or writes pointers, including the read-only status CLI and
release-guard controller. Older gateways fail closed on an unknown binding
in current. Older tools replaying audit fail closed on any entry containing
an unknown binding, even after finish removes it from current. Retain
compatible tools for rollback. Stop if any reader or writer is incompatible.

For a confirmed empty partition, activate the approved launch image with
one fingerprint before exposing the route. Verify both products on both
Ready Pods before first traffic. Once pointers exist, every image change
requires the following sequence, including a hotfix with an unchanged
fingerprint or a rollback. Production has no bundled product fallback.
Readiness alone cannot prove either document is available.

Each production write, rollout, rollback and traffic change needs explicit
owner and company approval for that action. The two partitions have
independent approvals, generations and CAS operations. The operator must
enforce the ordering across products.

1. Freeze concurrent changes. Save both status snapshots, image receipts,
   signed artifacts and direct Pod reads. Require a singleton binding per
   product, matching audit and two Ready Pods serving the same current image
   and the expected versions. Host rotation requires weight 100 throughout.
   Stop before prepare if either product has kill set. Verify both images
   can serve both generations of immutable assets for open tabs.
   For each product, rebind stable and candidate to the target fingerprint,
   preserving every other body field and its order. Recompute versions,
   sign and archive both as above. Reuse signed graphs if the fingerprint
   is unchanged.
2. **Prepare Game, then Motion.** Set `app` to `game` and then `motion`.
   Use separate snapshot paths, signed pairs, approvals and observed
   generations `G` for each product. Use the same target digest, extracted
   shell and registry. Dry-run each phase locally against fresh status.
   The write reads the live pointer and checks both archives.

```bash
set -euo pipefail
cli=scripts/releases/production-release.ts
scope=(--environment prod --app "$app")
node "$cli" status "${scope[@]}" > "$SNAPSHOT"
target=(--host-only --previous "$TARGET_STABLE" --candidate "$TARGET_CANDIDATE"
  --host "$TARGET_SHELL" --registry "$REGISTRY" --x-od-release "$TARGET_DIGEST"
  --actor "$OPERATOR" --reason "$CHANGE")
prepare=(activate "${scope[@]}" "${target[@]}" --phase prepare --expect-generation "$G")
node "$cli" "${prepare[@]}" --dry-run --snapshot "$SNAPSHOT"
```

3. After approval replace `--dry-run --snapshot "$SNAPSHOT"` with
   `--write-production --approval "$PREPARE_APPROVAL"`. Read status and audit
   after each CAS. Require G+1 with original image and graphs intact, both
   approved fingerprints and the matching temporary binding below. It holds
   the target rollout ID, fingerprint, stable and candidate. Equal fingerprints
   share one set member. Each image selects only its bound signed graphs.
   Each image serves its candidate unless kill is set after prepare. In
   that case verify its stable graph, which is also its emergency fallback,
   and preserve kill through finish. Do not mix product releases with a
   host transition.

| Order | Partition     | Binding      | Direct HTML GET | Release script      |
| ----- | ------------- | ------------ | --------------- | ------------------- |
| 1     | `prod#game`   | `gameHost`   | `/studios/game` | `od-game-release`   |
| 2     | `prod#motion` | `motionHost` | `/motion`       | `od-motion-release` |

4. **Roll once, only after both prepares.** Require fresh 200 HTML for both
   products on both original Pods with their respective prepared generations
   and versions. Monitor both documents and assets on each image throughout
   the roll. Stop on any mismatch or failure.
5. Require every old Pod drained and the same two Ready target Pod UIDs
   for both products. Collect a separate [readback](test-app-release.md#game-readback)
   for each row above. Match each running digest, X-OD-Release, descriptor
   SHA-256 and fingerprint to the approved image receipt. Check each
   document's generation and selected version against its own pointer.
   The CLI validates supplied evidence offline and never queries the cluster.
   Hold the freeze and independently verify the source and freshness of all
   reads. Use the earlier observation per pair as `observedAt` in UTC.
   The [live job receipt limit](env-tools.md) of 15 minutes applies through
   archive verification. Allow at most 60 seconds of forward clock skew.
   Recollect on expiry or any membership or state change.
6. **Finish Motion, then Game**, only after both products pass step 5.
   Reset `scope`, `target`, `SNAPSHOT` and `READBACK` for each product.
   Use its latest verified paired generation as `PAIR_GENERATION`.

```bash
node "$cli" status "${scope[@]}" > "$SNAPSHOT"
finish=(activate "${scope[@]}" "${target[@]}" --phase finish
  --expect-generation "$PAIR_GENERATION" --readback "$READBACK")
node "$cli" "${finish[@]}" --dry-run --snapshot "$SNAPSHOT"
```

7. After independent approval replace the dry-run and snapshot arguments
   with `--write-production --approval "$FINISH_APPROVAL"`. After each CAS
   require one generation increment (G+2 without an intervening guard),
   one fingerprint, target image and graphs, unchanged kill and weight,
   no temporary binding and a matching audit row. Verify both products
   on both Pods again, including old tab assets. Keep the freeze until both
   singleton pointers and the fleet agree.

On conflict, guard action or uncertain write outcome, stop and reread both
pointers and audits. Recheck the selected versions and collect fresh evidence.
Never replay a generation or clear a guard action to complete a rotation.

- If only one prepare committed, keep the original fleet. Complete preparation
  or finish the prepared partition against the original pair after step 5
  with the original image as the surviving target.
- During a partial rollout keep both bindings for both products. If aborting,
  restore the original image under separate approval. Repeat steps 5–7 with
  the restored Pods, original image receipt and original signed pairs.
- If one finish committed, keep the target fleet while completing the other.
  To roll back instead, first prepare the cleaned partition for the original
  image. Confirm both partitions cover both images on both Pods before
  rolling back. Repeat steps 4–7 towards the original image.
- After both finishes, reverse source and target and repeat the full sequence.
