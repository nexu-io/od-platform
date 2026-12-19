# Fixed Test App releases

## Interface design

A product supplies a browser-ready ESM build. The platform owns packing, signing,
archive verification and the pointer protocol. Game is the first product on this
path. Fixed Test opts in separately for each product.

| Boundary     | Contract                                                                                                                                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration | A reviewed build policy binds the App name to a repository, integration branch and dedicated Test publisher. A manual platform main build checks the requested product SHA against the branch tip. Only the platform job packs and signs the descriptor. Product code runs in a read-only job.                |
| Release      | Schema 1 `release.json` binds the product manifest, source SHA, entry, shared ranges, routes, styles and every relative file's SHA-256. Its `version` hashes the JSON body without that field. The CLI installs the attested artifact under a per-product store.                                              |
| Archive      | Under `app-releases/test/<app>/<version>/`, create `files/<relative-path>` conditionally, verify every read-back including collisions, then create and verify `release.json`. A partial upload never changes the pointer.                                                                                     |
| Pointer      | The separate pointer publisher uses schema 2 at `test#<app>`, sort key `current`. Each generation CAS appends an audit row in the same transaction. Validate stable, optional candidate and immutable emergency fallback against all serving hosts. Rollback advances the generation and retains old objects. |
| Registry     | Add an enabled product with a service URL and its name in `appDelivery`. Remove the Game fixture link, feature and synthetic upstream when enabling real Game. The gateway publishes no internal URLs. The default registry stays unchanged.                                                                  |
| Gateway      | A new document binds `@od/<app>` and its observed generation. Only declared files resolve at `/__od/releases/<app>/<version>/<relative-path>`. Old pages keep their URLs. A missing binding fails the affected App document closed. Motion keeps its existing delivery mode and URL space.                    |

The existing Test archive prefix and pointer reader select the remote store.
This change grants no cloud access. Enabling a service, changing network policy
and switching a deployed pointer each require separate Test rollout coordination.

## Producer handoff

Register the repository, branch and artifact publisher in
[`test-app-builds.json`](../registry/test-app-builds.json) through review. Each
additional App needs its own prefix grants and publisher. For Motion use the
[Test Motion procedure](#test-motion-archive-rehearsal). For Design use the
[Design procedure](#design-test-delivery). Keep staging, local Motion and pinned
Game rehearsal producers separate.

Dispatch **Build signed fixed Test App** from platform main with `app=game`
and the reviewed 40-character SHA at the tip of `nexu-io/opengame` branch `main`. The
workflow has no deployment or AWS step. It runs `node packages/game/build/install-hosted.mjs`
and `npm run build:game:hosted` in the product checkout. The product must supply
`packages/game/out/hosted/dist` with the following contents before the first dispatch.

- A browser ESM entry exposing the mount, lazy chunks and public assets with
  release-relative URLs. Keep type declarations, source maps and standalone
  HTML out of this distribution. No imports from a shared editor asset root.
- `.vite/manifest.json` with one entry, its CSS and static imports.
- `.vite/game.json` with `manifest` (the product's `open-design.json`) and
  `shared` (external host specifiers and compatible semver ranges, including
  React and its renderer). Substitute the registered name throughout for another App.

The platform archives the packed `app-release` workflow artifact for seven days.
Retain both approved builds, their platform and product SHAs and the serving
shell metadata for rollback. Download the packed output from each reviewed run.
Keep the operator store private and isolated by environment and App.

## Stage an approved release

Use a prospective Test registry with an enabled service and `"appDelivery": ["game"]`.
Keep the existing Motion entry and home. Repeat for both versions. With the
dedicated temporary App publisher session and no profile, run the following
commands for each downloaded artifact. Specify every serving host with `--host`.

```sh
cli=scripts/releases/motion-release.ts
version=$(node "$cli" install --app game --environment test --store "$STORE" --artifact "$ARTIFACT")
node "$cli" archive --app game --environment test --store "$STORE" --to "$version" \
  --source "$PRODUCT_SHA" --builder "$PLATFORM_SHA" --registry "$REGISTRY" --host "$SHELL_DIR"
```

The archive command pins the platform signer and builder commit, checks the
product SHA, validates files and host compatibility and verifies S3 reads.
On success it records the descriptor digest in `$STORE/test-<version>.sha256`.
This local receipt guards against skipping the upload. It cannot prove current
readability by a gateway. Re-run the same archive command to recover a lost
receipt. A collision with different content stops the operation.

## Switch after independent Test approval

Verify that the remote-capable shell is pinned, that both gateway identities
can read both graphs and that the real API is reachable from both Pods.
Use a separate temporary Test pointer publisher session. Read the current
generation and selected release before preparing the switch.

```sh
node "$cli" status --environment test --app game \
  --table refly-test-od-release-pointers --region us-east-1
node "$cli" activate --environment test --app game --store "$STORE" \
  --table refly-test-od-release-pointers --region us-east-1 \
  --registry "$REGISTRY" --host "$SHELL_DIR" --expect-generation "$GENERATION" \
  --expect "$CURRENT" --to "$NEXT" --fallback "$PREVIOUS" \
  --actor "$OPERATOR" --reason "$CHANGE_REFERENCE" --approval "$APPROVAL_REFERENCE"
```

Use `b4` as the expected initial selection only for a new key. For an existing
key use the observed state, even on the first real cutover. Keep stable and
fallback on approved hosted builds. A conflict requires a fresh read and review.
After the registry switch verify two new documents, their generation and
assets, absence of the fixture module, a real service response and unchanged
Motion. To roll back, activate the retained version with the latest generation.
Check that old lazy imports still work. Restore the fixture configuration before
returning to a bundled host. See [host rollout and leases](motion-release.md#additional-app-management-localtest).

## Rotate a shared Test gateway without standby

Keep both mounts, ingress, startup settings and routing switches unchanged.
Freeze other writes. Use the [dual-product registry](#test-motion-archive-rehearsal)
and each product's own signed graphs, archive receipts, store, publisher and
approval. There are **two independent transactions**. Never start a Pod
change until both partitions pass the checks below.

1. Verify image provenance and the archive for both digests. Extract each
   live Pod's complete `/app/shell` separately as `OLD_A` and `OLD_B`.
   Extract `NEXT_SHELL` from the target image pinned by digest. Retain a
   four-line operator receipt for **each** image using its verified build SHA
   and descriptor from the image. The CLI compares the digest, descriptor
   SHA-256 and fingerprint at finish. Verify provenance separately.

```bash
set -euo pipefail
descriptor="$NEXT_SHELL/.od-motion-host.json"
printf 'Test gateway %s\nPlatform %s\nHost SHA-256 %s\nHost fingerprint %s\n' \
  "$TARGET_DIGEST" "$PLATFORM_SHA" "$(sha256sum "$descriptor" | cut -d' ' -f1)" \
  "$(jq -er .fingerprint "$descriptor")" > "$IMAGE_RECEIPT"
cli=scripts/releases/motion-release.ts
common=(--environment test --registry "$REGISTRY" --table refly-test-od-release-pointers --region us-east-1)
game=("${common[@]}" --app game --game-test-partition game-mount-shared-test --store "$GAME_STORE")
motion=("${common[@]}" --app motion --motion-test-partition motion-mount-shared-test --store "$MOTION_STORE")
old=(--host "$OLD_A" --host "$OLD_B")
routing=()
```

2. Run each command block once with `site=("${game[@]}")` under the Game
   publisher and once with `site=("${motion[@]}")` under the Motion publisher.
   Record separate generations, selected versions and audit rows. Match
   both live descriptors to the original receipt and the single approved
   fingerprint on each pointer. If the target fingerprint is identical,
   skip pointer writes and still verify both builds and the rollout.

```bash
node "$cli" status "${site[@]}"
node "$cli" check-hosts "${site[@]}" "${old[@]}"
```

3. Use that partition's current generation `G` and anonymous version
   `CURRENT` (stable, or emergency fallback on kill). If the site runs
   `OD_ACCOUNT_ROLLOUT=1`, set `routing=(--account-rollout)` for both writes.
   In this mode a 100% candidate with empty rules and kill off serves even
   anonymous requests. The option only selects the readback expectation.

```bash
node "$cli" prepare-hosts "${site[@]}" "${routing[@]}" "${old[@]}" --next-host "$NEXT_SHELL" \
  --expect-generation "$G" --expect "$CURRENT" --actor "$OPERATOR" \
  --reason "$CHANGE" --approval "$PREPARE_APPROVAL"
node "$cli" status "${site[@]}"
```

4. Require G+1 and the matching audit row on **both** keys, the same old
   and new fingerprints, and unchanged stable, candidate, fallback, rollout ID,
   rules, weight and kill. On each old Pod require fresh anonymous 200 HTML
   from `/studios/game` and `/motion` with each product's G+1 and version.
   Check one old and one target shell against **each** pointer before rolling.
   The [asset check](motion-release.md#rolling-gateways) requires all shared
   URLs in both local directories. If builds differ, use separate staging
   copies with missing assets read back from the verified archive. Keep
   descriptors and existing files intact. Verify archive delivery from both
   builds independently. Stop on any missing asset, collision or mismatch.

```bash
node "$cli" check-hosts "${site[@]}" --host "$STAGED_OLD" --host "$STAGED_NEXT"
```

5. Only after both checks pass, roll the approved digest while keeping
   a Ready replica in service. Repeat the checks during overlap. Monitor
   both documents, `X-OD-Release` and lazy assets from old tabs. Stop on
   errors or unexpected versions. Keep both fingerprints through the rollback
   window. After drain, extract both Ready target shells. Collect separate
   [readbacks](#game-readback) on the same two Pod UIDs and digest. Use
   `test#game-mount-shared-test` with `od-game-release` and
   `test#motion-mount-shared-test` with `od-motion-release` from `/motion`.
   Recheck both statuses and use each observed pair generation and receipt.

```bash
live=(--host "$NEW_A" --host "$NEW_B")
node "$cli" check-hosts "${site[@]}" "${live[@]}"
node "$cli" finish-hosts "${site[@]}" "${routing[@]}" "${live[@]}" \
  --image "$TARGET_DIGEST" --image-receipt "$IMAGE_RECEIPT" --readback "$READBACK" \
  --expect-generation "$PAIR_GENERATION" --expect "$CURRENT" \
  --actor "$OPERATOR" --reason "$CHANGE" --approval "$FINISH_APPROVAL"
node "$cli" status "${site[@]}"
```

6. Verify both G+2 audit entries, only the target fingerprint and fresh
   per-Pod documents for both products. Retain both builds and asset sets.

**Partial failure and rollback.** On conflict or uncertain outcome reread
both statuses and audits. If only one prepare succeeded, leave all Pods on
the original digest. Retry the missing prepare with fresh approval and
expectations, or finish the prepared key back to the original with its
receipt and fresh readback. During overlap, keep both pairs until the chosen
digest is fully serving. If either finish already removed the original,
stay on the target and **prepare the original again on every cleaned key**
before rolling back. Repeat step 4 for both keys with the direction reversed.
After the restored Pods drain their predecessors, finish both to the original.
Never replace a host with `activate`, `set-pointer` or a direct write.

For the isolated sm site use a checkout that also carries the sm registry
and signer support. Use its exact paired registry, `game-mount-sm-28c51f5b`
and `motion-mount-sm-28c51f5b` in the arguments and readbacks, and the
matching `--builder` SHA for each product's signed graphs. Main alone does
not register those partitions. Never substitute the ordinary Test keys.

## Rotate the fixed Test gateway

On `apps-test.powerformer.net` keep Motion bundled. The fixed Game key is
`test#game-mount-1214`. Use the [shared Test sequence](#rotate-a-shared-test-gateway-without-standby)
with the actual fixed registry, its Motion service and `om_session` binding.
Use the Game publisher with the following arguments and collect Game readback
from `/game/app/`. Check the bundled Motion page, pin and assets on both
builds. There is no separate Motion pointer to prepare here.

```bash
site=("${common[@]}" --app game --game-test-partition game-mount-1214 --store "$GAME_STORE")
routing=()
```

For a fixed image carrying the Design mount, keep its verified five-line
`image.txt` with `Design gateway`, `Platform`, `Motion`, `Host SHA-256` and
`Host fingerprint`. Use it for Game finish as well. The original fixed
image can use its four-line Test receipt on rollback. Use the checkout
containing both this change and the Design release support for
`test#design-mount-fixed-test`. Under the dedicated Design publisher,
use `--app design --design-test-partition design-mount-fixed-test`, its
own store, signed frames, distinct fallback and Design readback. When
both products are mounted, require the same pair and successful checks
on **both Game and Design** before changing Pods in either direction.
Keep the Design receipt requirement for Design finish.

## Rotate an OGSD Game host

Use this procedure only for the [OGSD lane](ogsd-game-mount.md) with an
existing hosted release. A fresh key starts with one fingerprint via the
initial activation above. Freeze product and gateway changes for the window.
Keep the exact rendered registry, both image receipts, signed graphs and
archive receipts. Verify both generations' hashed assets are archived and
readable across replicas. Stop on a missing file or a URL collision.

```bash
set -euo pipefail
cli=scripts/releases/motion-release.ts
lane=(--environment test --app game --game-test-partition game-mount-ogsd-bd3dd431
  --table refly-test-od-release-pointers --region us-east-1 --store "$STORE" --registry "$REGISTRY")
old=(--host "$OLD_A" --host "$OLD_B")
node "$cli" status "${lane[@]}"
node "$cli" check-hosts "${lane[@]}" "${old[@]}"
```

1. Match `test#game-mount-ogsd-bd3dd431/current`, the latest audit entry,
   generation `G`, selected version `CURRENT` (stable or emergency on kill),
   and one fingerprint to both serving Pods. Extract each complete
   `/app/shell` into its own directory. Match descriptor SHA-256 and
   fingerprint to the receipt. Extract `NEXT_SHELL` from the verified target
   image by digest. If the fingerprints are identical, keep the single
   approval and do the same rollout and readbacks without pointer writes.
2. With a separate pointer approval, add the target before changing any Pod.
   This checks every active, candidate and fallback graph against both builds.
   The two live hosts must still agree. Only the next image may differ.

```bash
node "$cli" prepare-hosts "${lane[@]}" "${old[@]}" --next-host "$NEXT_SHELL" \
  --expect-generation "$G" --expect "$CURRENT" --actor "$OPERATOR" \
  --reason "$CHANGE" --approval "$PREPARE_APPROVAL"
node "$cli" status "${lane[@]}"
```

3. Require generation G+1, exactly both fingerprints, unchanged selection
   fields and a matching new audit row. Wait for both old Pods to return
   that generation and version on fresh Game HTML. Roll the approved digest
   only now. Watch Game HTML and assets through the mixed period. Stop on
   any 503, unexpected version, asset failure or Motion regression.
4. Require rollout completion, zero serving or draining old Pods and two
   Ready target Pods. Extract new directories `NEW_A` and `NEW_B`, match
   both descriptors to the receipt and collect the [readback](#game-readback).
   Save the five plain-text lines of the verified target image's
   [OGSD receipt job summary](../.github/workflows/ogsd-gateway.yml)
   in `IMAGE_RECEIPT`. Preserve the lines beginning with `OGSD gateway`,
   `Platform`, `Motion`, `Host SHA-256` and `Host fingerprint` in that order.
   Empty lines and whitespace-only lines are ignored.
   The CLI checks `--image` against the receipt digest and both Pod records,
   and the receipt's host SHA-256 and fingerprint against both extracted
   descriptors. The pointer stores fingerprints only. A shell directory
   cannot prove its image digest. Verify the receipt's origin, both commit
   SHAs, image provenance and actual running digests independently.
   Recheck status. Set `PAIR_GENERATION` to the observed G+1. With separate
   approval remove the retired fingerprint.

```bash
live=(--host "$NEW_A" --host "$NEW_B")
node "$cli" check-hosts "${lane[@]}" "${live[@]}"
node "$cli" finish-hosts "${lane[@]}" "${live[@]}" --image "$TARGET_DIGEST" \
  --image-receipt "$IMAGE_RECEIPT" --readback "$READBACK" --expect-generation "$PAIR_GENERATION" --expect "$CURRENT" \
  --actor "$OPERATOR" --reason "$CHANGE" --approval "$FINISH_APPROVAL"
node "$cli" status "${lane[@]}"
```

5. Verify G+2, only the target fingerprint, both audit entries and fresh
   Game documents on each Pod. Retest Motion and lazy imports from old tabs.
   Keep both images, graphs and assets for rollback.

On conflict or uncertain write outcome, reread current and audit before
any further action. Never replay a generation or use `activate` or
`set-pointer` to rotate hosts. Before preparation succeeds, stay on the
old image. While both are approved, keep the pair until one side is fully
serving. To abort, restore the original digest under rollout approval,
repeat step 4 with the restored Pods, original image receipt and fresh evidence, then finish
to the original fingerprint. After cleanup, reverse source and target and
repeat both CAS steps with new approvals. Keep the window open until the
single remaining fingerprint is confirmed.

### Game readback

Collect a fresh operator receipt from the rollout controller and direct
per-Pod reads under the change freeze. Record the Pod UID, Ready condition,
running manifest digest, verified local `.od-motion-host.json` fingerprint
and `od-game-release` generation and version from a fresh 200 HTML GET
of `/studios/game` with `Accept: text/html` and the correct host. Require
both Pods to match the approved target. A probe or two load-balanced
requests cannot establish this. Set `drained` only after every other Pod
has left service and drained. Record two distinct Kubernetes Pod UIDs from
`metadata.uid` in canonical lowercase UUIDv4 format. Use the earlier of the
two observations for `observedAt`. Use RFC 3339 UTC with `Z` or `+00:00`
and optional fractional seconds of any precision. The CLI reuses the
[live job receipt limit](env-tools.md) of 15 minutes and tolerates up to
60 seconds of forward clock skew. Use synced clocks and recollect both
reads on expiry or membership changes.

```json
{
  "partition": "test#game-mount-ogsd-bd3dd431",
  "observedAt": "2026-12-17T12:30:00.000Z",
  "drained": true,
  "pods": [
    {
      "uid": "275248ed-3a10-4101-8cfc-21fb3ae08bdd",
      "ready": true,
      "image": "sha256:<digest>",
      "fingerprint": "<hash>",
      "generation": 42,
      "version": "<graph>"
    },
    {
      "uid": "2fe65aad-9a59-49fb-8b8a-e563ae17a7c9",
      "ready": true,
      "image": "sha256:<digest>",
      "fingerprint": "<hash>",
      "generation": 42,
      "version": "<graph>"
    }
  ]
}
```

Replace all examples with observed values. For [production](production-app-delivery.md#shared-gateway-rotation-and-rollback),
collect separate `prod#game` and `prod#motion` receipts on the same two Pods.
For Motion use `/motion` and `od-motion-release` with its own generation and version.
The CLI validates the supplied evidence offline. The operator must verify
its source and freshness and keep it with the approval and raw reads.

## Isolated Game rehearsal

For the fixed Test gateway, set the private registry field
`gameTestPartition` to the reserved `game-mount-<suffix>` value and use the
same value with `--game-test-partition` on every pointer command, including
`status`. The publisher requires matching values for writes. Keep `--app game`
for the signed graphs. Only the DynamoDB identity changes. The gateway reads
the isolated key and retains the Game archive URLs. It never falls back to the
ordinary Game partition.

This mode exposes anonymous JSON reads for health, the public games list,
the external feed and agent runtimes. The gateway creates a new upstream
request, without browser credentials. Other Game API calls, writes, Game
authentication and redirects are unavailable. Keep the Motion callback and
session unchanged. Restore the prior signed version with a new generation
before disabling delivery, restoring the fixture and removing the two Test
network rules. Keep the audit rows and both signed graphs for existing pages.

On fixed Test, both unsigned Game services also accept `GET` and `HEAD` at
`/cloud-api/games` and `/cloud-api/games/external-feed`. The gateway uses the
Game service selected by the isolated registry and forwards only the existing
catalogue query fields (`limit`, `offset`, `cursor`, `locale`, `category`, `sort`).
These reads always run as a guest, even in a signed-in browser. Keep session
operations on `/api/game`. No `gameCatalogueOwner` entry is needed.

## Game OIDC on fixed Test

The private registry opts in by selecting the exact `fixedServiceUrl` in
[game-mount.json](../registry/game-mount.json) for Game. Keep the isolated
`gameTestPartition`, Game app delivery, the fixed Test Motion service and its
shared session setting. The gateway refuses this target outside Test or with
assertion signing enabled. Only the derived `gameTestOidc: true` reaches the
shell. Switching the service back to `serviceUrl` restores anonymous rehearsal.

AMR Test must register the Game client with the callback
`https://apps-test.powerformer.net/auth/game/callback`. Route the Game auth
and API prefixes to the gateway ahead of Motion. On the fixed preview host,
send `/cloud-api/games/*/play` and its children directly to the Game API.
Keep Motion's existing play paths. The gateway translates the isolated
preview URL returned by Game main, preserving the revision and relative
asset base. Do not serve executable preview content on the shell host.

Check the two clients with the same QA identity in one browser. Open a Game
project, save, reload, check the revision and play the preview. Repeat after
switching accounts and workspaces. A different active external workspace
requires a matching Game membership and selection before reads can resume.
Check that sign-out invalidates Game and closes the old stream in every tab.
Pilot tool callbacks and task execution require separate work.

### Feature intake

- Design and scope follow the owner's fixed Test Game OIDC dispatch
  `task_0cd3fd696d00` and the [isolated Game rehearsal](#isolated-game-rehearsal).
  The platform owns gateway and shell changes. Game owns the hosted app.
- Test only, off by default. The platform team should review removal of the
  dedicated service selection by 2027-01-31. No new environment variable.
- Reuse the existing Game mount, API prefix and auth namespace. The sign-in
  and reload actions reuse translated shell labels. No new tracking events.

## Test Motion archive rehearsal

Use only the [Test site mode](production-site-routing.md#rehearsal-on-the-ordinary-test-host)
with `OD_TEST_SITE_HOST=apps.open-design.powerformer.net`, all three site switches,
the verified Test proxy chain and `OD_APP_ARCHIVE_PREFIX=app-releases/test/`.
Omit `OD_GAME_TEST_OVERLAY`, the legacy mount and full-site settings, and both
local stores. Add both `"motionDelivery": "import-map"` and
`"motionTestPartition": "motion-mount-shared-test"` to the
[shared Test registry](shared-game-test.md), retaining `game-mount-shared-test`.
Both fields default to absent. The legacy overlay and lane reject the combined
registry. Keep lane and fixed Test registries, keys and local stores unchanged.

Verify the following grants in the Test account (186593931982, us-east-1)
before use. Stop on missing access or shared write permissions.

- The cover gateway archive reader needs `s3:GetObject` on
  `refly-test-od-gateway-assets-186593931982/app-releases/test/motion/*`.
  The temporary `refly-test-od-motion-artifact-publisher` needs only
  `s3:PutObject` with `If-None-Match: *` and `s3:GetObject` for read-back
  on this same prefix. Exclude Game writes, overwrite and delete.
- On `refly-test-od-release-pointers`, allow the gateway pointer reader
  consistent `dynamodb:GetItem` for `test#motion-mount-shared-test` in
  addition to its existing Game read. Grant the temporary
  `refly-test-od-motion-pointer-publisher` only this Motion leading key
  for `dynamodb:GetItem`, `dynamodb:Query` and transactional
  `dynamodb:PutItem` on current and audit rows. Exclude this key from
  the Game publisher's writes. Neither publisher needs the other's role.

Dispatch **Build signed fixed Test App** on platform main with `app=motion`
and the reviewed tip of `nexu-io/openmotion` branch `pilot/mfe`. The read-only
job builds and tests the package and composes the ESM distribution. The signing
job packs it, checks the startup graph and attests the descriptor. Retain
`app-release` and both SHAs at each approved tip before advancing the branch.
A historical SHA cannot be dispatched after the tip moves. The legacy
`ci.yml` descriptor cannot be used for this partition. Verify the remote-capable
gateway digest, matching host descriptors and all serving shell files.

Run install and archive once per artifact in a private Motion store. Save
the two returned digests as `PREVIOUS` and `NEXT`.

```bash
set -euo pipefail
cli=scripts/releases/motion-release.ts
scope=(--app motion --environment test --store "$STORE")
site=("${scope[@]}" --registry "$REGISTRY" --motion-test-partition motion-mount-shared-test)
hosts=(--host "$SHELL_A" --host "$SHELL_B")
ddb=(--table refly-test-od-release-pointers --region us-east-1)
build=(--source "$PRODUCT_SHA" --builder "$PLATFORM_SHA")
version=$(node "$cli" install "${site[@]}" "${build[@]}" --artifact "$ARTIFACT")
node "$cli" archive "${site[@]}" "${hosts[@]}" "${build[@]}" --to "$version"
```

Verify read-back and receipts for both graphs. Switch to the separately
approved Test pointer publisher. Save current state and audit for
`test#motion-mount-shared-test`. Stop on unexpected state or conflict.
Use `0` and `b4` as expectations only for a confirmed new key. Activate
N−1 first if necessary. Use the latest observed generation and selected
release for each approved step. Keep N−1 as the immutable fallback.

```bash
motion_status() { node "$cli" status "${site[@]}" "${ddb[@]}"; }
motion_switch() {
  node "$cli" activate "${site[@]}" "${ddb[@]}" "${hosts[@]}" \
    --expect-generation "$1" --expect "$2" --to "$3" --fallback "$PREVIOUS" \
    --actor "$OPERATOR" --reason "$CHANGE" --approval "$4"
  motion_status
  node "$cli" check-hosts "${site[@]}" "${ddb[@]}" "${hosts[@]}"
}
motion_status
# Only if N−1 is not already active
motion_switch "$INITIAL_GENERATION" "$CURRENT" "$PREVIOUS" "$BASELINE_APPROVAL"
motion_switch "$PREVIOUS_GENERATION" "$PREVIOUS" "$NEXT" "$FORWARD_APPROVAL"
motion_switch "$NEXT_GENERATION" "$NEXT" "$PREVIOUS" "$ROLLBACK_APPROVAL"
```

Pause between steps until both replicas report the intended generation on
fresh Motion documents. Record the version, `X-OD-Release`, Pod digests,
unchanged Game version and generation, and old and new lazy module reads.
Then repeat the [Game procedure](shared-game-test.md) with its own store,
publisher and key while holding Motion fixed. Preserve both graph pairs and
audit history through handback. Restore any prior rollout with reviewed
`set-pointer` state, a fresh generation and separate approval.

## Design Test delivery

The platform main build accepts the reviewed tip of nexu-io/open-design cloud/main.
Its unprivileged job runs the hosted installer, build:design:hosted and inventory
verification against the reviewed SHA. It stages dist as product and includes the
frame descriptor and separate frames tree. The signing job reads
the resulting product and frame trees as data. Test pack recomputes the frame
revision over sorted relative names and SHA-256 hex digests, each terminated by
NUL. A distributed JS module must reference that revision and the signed inventory includes
frame-release.json. Preserve the entire app-release artifact. The old
publish-design-test rehearsal cannot supply any pointer target.

Use the Game procedure above with these differences.

- Prepare a prospective registry using the exact service and designTestPartition
  pair in [design-delivery.ts](../registry/design-delivery.ts). Include design in
  appDelivery. Shared Test uses the shared site registry with Design added.
  Runtime routing requires the separately reviewed mounted cloud router.
- Install with --environment test --app design --builder PLATFORM_SHA. Each
  installed version retains its own builder pin. Archive with that same builder,
  product --source and --design-test-partition. The dedicated archive role
  conditionally stores frames/REVISION/ beside files/ before release.json.
  Pin both verified frame revisions to their archive versions on the gateways
  and retain historical digests. Verify both replicas before activation.
- For status and every pointer operation, use --registry, --design-test-partition,
  --environment test, --table refly-test-od-release-pointers and --region us-east-1.
  The two new keys are test#design-mount-fixed-test and test#design-mount-shared-test.
  Each requires its own pointer publisher. Never reuse test#design. Start a
  new key at generation 0 with --expect b4. Supply different signed stable and
  fallback releases, both archive receipts and two distinct live --host directories.
  Reverse the pair and advance generation to roll back.
- Follow the OGSD host rotation order. Run prepare-hosts with both live hosts and
  --next-host. Roll only after both fingerprints are approved. After drain,
  collect fresh readbacks from two distinct Ready pods for this exact key, image,
  fingerprint, generation and selected version. Run finish-hosts with those hosts,
  --readback, --image and --image-receipt. Use the five-line OGSD receipt format
  with first line `Design gateway sha256:...`. Preserve old assets throughout.

### Fixed Test before the platform merge

Use the reviewed `feat/design-gateway` head for Design only. A repository
administrator pins its full commit in `OD_DESIGN_TEST_BUILDER_SHA` for the
approved build window. Leave this variable unset otherwise. Record the
reviewed builder and product SHAs independently of the artifact. Dispatch
`build-test-app.yml` on that exact branch with `app=design` and
`source=<reviewed cloud/main tip>`. Clear the variable after the builds.
Only the existing main workflow and this exact Design Test workflow ref
are accepted with the pinned builder digest. Neither a PR ref nor a run
of the old rehearsal qualifies. Keep Motion and Game builds on main.
This workflow grants no archive, pointer, image or Orbit permissions.

On `apps-test.powerformer.net` retain bundled Motion, the existing Game
partition and home, the Motion services and `om_session`. Append the fixed
Design service with `features.platformSession=true`, append `design` to
`appDelivery` and set `designTestPartition=design-mount-fixed-test` in the
Test chart. The [mounted API](design-assertion.md#opt-in-test-gateway)
must use its own gateway-only listener and a matching fixed-test verifier.
Do not change the standalone Design callback. Leave this opt-in disabled
until the gateway image, Access check, both graphs and frame bindings are
reviewed. Disable Design and remove its signing and frame settings together
to return to the two-product registry.

### Fixed Design gateway build window

The Docker context is the merge source `c2c008bf3afd1cfe26bc81d0f63aaa53638b1a9f`
with tree `f4981a60562caab05f5adf93dd609acfc95fde0a`. It includes the Design
sidebar (#398) and main through `f7ba927082cfbad8b68ff34a2823a26829f5f407`,
including mounted host rotation (#397) and the Game main signing source
(#396). The follow-up commit pins this source and tree in
`scripts/lib/design-gateway.json`.

1. Verify #400 contains the pinned source and tree. Its merge commit
   `6f7ba427cf797abe86332cbced249f9ad59e31ed` includes #401 on the base.
   Review #410 on that exact base. Check the target has not moved and
   the preview merge tree matches the reviewed #410 head before merging.
   Use a merge commit with that base and head as its two parents in order.
   Only the resulting #410 merge commit with the same tree as its reviewed
   head can be `BUILDER`. Keep #356 open and ready against `feat/design-release`.
2. Obtain a fresh Odcrew approval of **that exact builder commit** on #356.
   Confirm the latest writer review by `open-design-crew` has the builder SHA,
   record its numeric review ID and check for outstanding change requests.
   A review of the old source or of the pre-merge head cannot authorize this build.
3. For the build window the platform owner pins `OD_DESIGN_TEST_GATEWAY_BUILDER_SHA`
   to `BUILDER` and `OD_DESIGN_TEST_GATEWAY_REVIEW_ID` to that review ID.
   Keep both unset outside the window. These pins are independent of the app builder.
4. Dispatch `site-merge-gateway.yml` at `feat/design-gateway` with that branch
   name, the pinned Docker source above as `source` and `register_orbit=false`.
   The signer is the pinned builder. The only published image tag is
   `test-only-feat-design-gateway-<source>`. Keep this workflow variant off main.

The image uses `OD_TEST_REMOTE_HOST=1` with the pinned Motion tarball. Keep
Motion bundled in the fixed Test registry. Before publication the isolated
container must start, serve the shared modules and Motion entry, and pass the
host fingerprint and asset inventory checks. The digest pull must preserve
the descriptor SHA. Keep the signed `test-only.json`, `shell.tar` and five-line
`image.txt` alongside the image digest. Pass `image.txt` to `finish-hosts` as
`--image-receipt` with the independently observed serving shells and pod
readbacks. The JSON receipt also binds the source tree, builder and approval ID.

The archive job verifies all four subjects before assuming its dedicated
role. It conditionally creates and reads back the hashed assets and completion
manifest at `fixed-design-shell/test/<full-source-sha>/assets/` in the Test
bucket. If only the archive job failed, rerun that job after fixing access.
Keep the original publish attempt in the build ID.

#### Verify and register the fixed Test build

Use the reviewed workflow checkout, a current GitHub CLI with attestation
support, GHCR read access and a private temporary directory. Download the
receipt artifact into an empty directory. Supply the independently recorded
builder SHA, publish run and attempt, and image digest. Export the recorded
numeric #356 review ID as `OD_DESIGN_TEST_GATEWAY_REVIEW_ID` locally for both
verification and registration. The live approval must still match the signed receipt.

```bash
bash scripts/register-design-gateway.sh "$BUILDER" "$RUN.$ATTEMPT" "$DIGEST" "$SIGNED" --verify
```

This checks the approval, signatures, reconstructed receipts, successful
publish attempt and archive readback step. Clear both temporary repository
variables after verification. For approved registration only, run the same
command with `--register` and pipe a single newline-terminated one-day Orbit
token on stdin from its issuing process. Never put the token in arguments,
logs or a repository. The script repeats verification and checks the token
hash against Orbit for exactly `build`, environment `test` and application
`app_3c25fc36b31149c5a31a993e0ab9ba64`. The issuer must revoke it immediately
on success or failure and confirm revocation via `orbit tokens list`. Retain
the release ID and verify the source, digest and
`nexu-io/od-platform:<signed-run>.<signed-attempt>:test-only` in Orbit.
The environment status reader accepts this receipt only for the fixed Test
application and origin with the exact Design ref, pinned source, matching run
URL and digest-only gateway image. It reads the desired inventory from the
isolated prefix and blocks promotion even when all status layers match.
No Orbit credential enters the branch workflow. Neither step deploys or writes pointers.

#### Preserve shell assets on rollback

The pinned gateway serves current files from `/app/shell/assets` first. For a
missing hashed path it asks the shared archive for `assets/<filename>`. The
fixed reader cannot read the dedicated prefix. Confirm prior shell asset
availability on every serving replica before a rollout. Retain the signed
artifact beyond the rollback window. Do not put extracted directories or
manual copies on the serving path.

The previous image pin comes from the successful fixed Test deployment
`dep_beaaee0a579343efa26f6468cc8dc77e` of `rel_8549fb7dec7748848a1cc78e19473c8c`.
Confirm that this exact digest is the approved rollback target. Stop for a
new review if the target has changed. Use the reviewed checkout with built
contracts, trusted Docker, GHCR read access and GitHub attestation access.
Supply the independently recorded builder, run and digest from registration,
the original signed downloads and a new path under a private directory.

```bash
PREVIOUS_DIGEST=sha256:22967222cb664ea20daaa0194ed789fddd482010408b569dba4cdfb80cd3d98d
docker pull "ghcr.io/nexu-io/od-platform-gateway@$PREVIOUS_DIGEST"
node scripts/check-design-shell.ts --rollback "$BUILDER" "$RUN.$ATTEMPT" "$DIGEST" \
  "$SIGNED" "$PREVIOUS_DIGEST" "$NEW_DIRECTORY"
```

Preparation requires connectivity for verification. It verifies the four
Design subjects and the previous gateway's main release attestation at
`24b764c983782d86e88ee917c2e1c54438e94c27`. It unpacks the exact bytes
matching the signed receipt, checks the local image and container identity,
then copies the previous shell without starting the container. It preserves
the previous document, host descriptor and startup files, adds only missing
hashed assets and rejects byte collisions before publishing the directory.
The one-directory inventory check used before image publication cannot
produce a rollback directory.

For an independently approved rollback, mount the successful output
read-only as the previous gateway's shell on every replica and verify both
asset sets before switching traffic. Without that preparation or another
verified source for all hashes, stop the rollback.
