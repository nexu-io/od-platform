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
additional App needs its own prefix grants and publisher. Keep the existing
Motion, Design, staging and pinned Game rehearsal producers separate.

Dispatch **Build signed fixed Test App** from platform main with `app=game`
and the reviewed 40-character product commit at the tip of `pilot/mfe`. The
workflow has no deployment or AWS step. It runs `node packages/game/build/install-hosted.mjs`
and `npm run build:game:hosted` in the product checkout. The product must supply
`packages/game/dist` with the following contents before the first dispatch.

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

Check the grants in infra/cloud#430 against the actual Test gateway identity
before use. Stop if any grant is missing.

- Confirm the cover gateway's service account uses the archive reader covered
  by `od_gateway_assets_fixed_reader` and can read `app-releases/test/motion/*`.
  If the role differs, have infra verify its equivalent grant first.
- Verify DynamoDB `LeadingKeys` includes `test#motion-mount-shared-test` for
  the Test pointer reader and the separate pointer publisher. Confirm the
  reader can get current state and the publisher can read state and audit
  and transact both writes. Preserve the separate Game key and grants.

Retain two approved `motion-independent-release` artifacts attested by
platform main `ci.yml`, each with its platform builder and pinned Motion SHA.
Use their `motion-release` directories. The generic Test App builder does not
produce these. Verify the remote-capable gateway digest, matching host
descriptors and all serving shell files. The dedicated Test Motion publisher
`refly-test-od-motion-artifact-publisher` needs conditional creation and
read-back only under `app-releases/test/motion/`. Verify grants with infra
before use. Stop if the identity or authorizations are missing.

Run install and archive once per artifact in a private Motion store. Save
the two returned digests as `PREVIOUS` and `NEXT`.

```bash
set -euo pipefail
cli=scripts/releases/motion-release.ts
scope=(--app motion --environment test --store "$STORE")
site=("${scope[@]}" --registry "$REGISTRY" --motion-test-partition motion-mount-shared-test)
hosts=(--host "$SHELL_A" --host "$SHELL_B")
ddb=(--table refly-test-od-release-pointers --region us-east-1)
version=$(node "$cli" install "${scope[@]}" --artifact "$ARTIFACT")
node "$cli" archive "${site[@]}" "${hosts[@]}" --source "$PRODUCT_SHA" --builder "$PLATFORM_SHA" --to "$version"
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
