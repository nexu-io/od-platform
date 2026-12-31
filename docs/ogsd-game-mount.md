# OGSD Game acceptance window

This temporary Test mode serves the hosted Game package on the existing full-site gateway.
The platform team owns `OD_OGSD_GAME_MOUNT` (absent or `0` by default, `1` for the window).
Any other value fails startup. The removal target is 2027-01-20.

## Traffic and identity

- Only HTML GETs for `/studios/game`, `/explore`, `/editor/:id` and `/play/:id` under that base enter the Game shell.
  The original SPA must perform a full document navigation when entering this scope. A client-side route change in that SPA never reaches the gateway.
  Leaving the scope uses a document navigation. The root, old queries, `/game`, `/auth/*`, `/motion-api`, `/cloud-api`, `/api/games`, original assets and WebSocket upgrades retain their owners.
- The Game document embeds its own registry and imports the release from `/motion/_shell/__od/releases/game/<version>/`.
  Motion keeps its packaged product, public registry and login. A failed Game pointer read returns a 503 on the Game document.
- The [API handler](../apps/gateway/src/ogsd-api.ts) restricts `/api/game/*` by resource and method.
  GETs under `games/:id/play/` can read raster images, including nested `~t/:token/` paths.
  A `.publication/:publicationId/` prefix can follow `play/` or the token. It requires a lowercase
  hexadecimal UUID and also permits HEAD for the pinned image.
  Other [file reads](game-mounted-api.md#mounted-file-reads) include fetch-only source files and exports under the configured storage bucket.
  Game verifies access. The gateway requires a matching image type and keeps executable previews on the isolated origin.
  Game uses the original login, a Game return path, the existing joint logout and only the original Game session upstream.
  The shell pins writes to its current Game user and workspace. The gateway verifies them against a fresh session on each write.
- Billing reads and cross-product web publishing use `/motion/_shell/game/api/game/` so the browser sends both cookie scopes.
  Both require a verified Game session matching the shell's user and active workspace.
  Only `GET account/billing` works before the first Motion login, when no Motion session cookie exists.
  Publishing always requires Motion. A supplied Motion session must be valid (401 otherwise) and match the external account and active workspace (403 for `account_mismatch` or `workspace_mismatch`).
  The original site owns the checkout page. No new OAuth client, callback, cookie scope, model preview, tracking event or translation is required.

## Required Test inputs

Use the [lane origins](../registry/ogsd-game.json) and [public routes](../registry/ogsd-public.json).
The runtime overlay owns these values. Keep the default product registry unchanged.

| Setting                                                                   | Required value                                                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `OD_DEPLOYMENT_ENV`, `OD_EXIT_ORIGIN`                                     | `test`, `https://opengame-ogsd.powerformer.net`                                                   |
| `OD_MOUNT_BASE`, `OD_SERVICE_PREFIX`, `OD_SHELL_ASSET_PREFIX`             | `/motion`, `/motion/_svc`, `/motion/_shell`                                                       |
| `OD_GAME_SERVICE_URL`, `OD_GAME_FULL_SITE_URL`, registry Game service     | `http://opengame-0-bd3dd431.orbit-opengame-bd3dd431.svc.cluster.local:4173` for all three         |
| Registry Motion service, shared session cookie                            | `http://openmotion-ogsd-api.openmotion.svc.cluster.local`, `omm_session`                          |
| Registry delivery                                                         | `"appDelivery": ["game"]`, `"gameTestPartition": "game-mount-ogsd-bd3dd431"`, no `motionDelivery` |
| `OD_GAME_STORAGE_ORIGIN`                                                  | `https://s3-opengame-ogsd.powerformer.net` with uploads under `/opengame/`                        |
| Game runtime preview origin                                               | `https://preview-opengame-ogsd.powerformer.net`                                                   |
| `OD_POINTER_DDB_ENABLED`, `OD_POINTER_DDB_TABLE`, `OD_POINTER_DDB_REGION` | `1`, `refly-test-od-release-pointers`, `us-east-1`                                                |
| `OD_POINTER_DDB_READ_ROLE_ARN`, `OD_APP_ARCHIVE_PREFIX`                   | Approved Test pointer reader and `app-releases/test/` with the existing Test archive              |

Keep the full-site trusted proxy ranges, Motion cookie path and ingress unchanged.
Game document CSP extends the existing report-only policy or the one generated with `OD_SHELL_CSP_REPORT_ONLY=1`.
Check enforced CSP separately. Leave `OD_GAME_SIGNING_*` and `OD_GAME_MODEL_PREVIEW_ORIGIN` unset.

## Readiness and recovery

1. After image publication approval, manually dispatch [Publish gateway image](../.github/workflows/publish-gateway-image.yml) on the reviewed main tip.
   Set only `compose_motion=true` and `ogsd_game_host=true`. Asset archival must be required. Leave registration, bootstrap and fixed Test host inputs off.
   The [OGSD workflow](../.github/workflows/ogsd-gateway.yml) composes the pinned Motion package, verifies the shared files, publishes a distinct OGSD tag, checks its registry digest and archives the immutable gateway assets.
   It does not register or deploy anything. Normal main images still omit the host descriptor.
   Retain the complete plain-text receipt from each successful run for `finish-hosts --image-receipt`, including the rollback image.
   Verify the digest, platform and Motion commits, descriptor SHA-256 and fingerprint.
   Verify the build run and digest against `ogsd-gateway.yml` and use the same digest on both replicas.
2. Pair the Game backend, original navigation changes and hashed locale files with the reviewed hosted build.
   Follow the [Test release process](test-app-release.md) for two approved compatible graphs, retaining source and builder SHAs, host fingerprints and rollback digests.
   Only the registered branch tip is eligible for a build.
   Extract the entire `/app/shell` from each serving replica. Require both `.od-motion-host.json` hashes to match the build receipt.
   Supply a separate `--host` for each extracted directory to check shared file bytes, platform capabilities and dependency ranges for both graphs.
3. After the freeze and explicit Test approvals, use `--app game --environment test --game-test-partition game-mount-ogsd-bd3dd431 --registry <rendered-products.json>`
   with `archive`, `status`, `activate` (including product rollback), `check-hosts`, `prepare-hosts` and `finish-hosts`. Use the table and region above for pointer commands.
   Verify `test#game-mount-ogsd-bd3dd431` / `current` and the Game archive independently.
   For initial enablement, verify the baseline with the flag off. Verify the selected graph and generation on each Pod after enablement.
4. For every image change with Game live, follow [Rotate an OGSD Game host](test-app-release.md#rotate-an-ogsd-game-host).
   Each Pod compares its own descriptor fingerprint with the pointer set. An unapproved host returns 503 for Game even when Ready.
   Add the target by CAS before rollout, confirm both old Pods see the pair, roll and drain, then require two Ready target Pods and direct reads before the cleanup CAS.
   Rollback uses the same sequence in reverse. During a partial rollout keep both approvals until the surviving pair passes readback.
   OGSD packages Motion in the gateway and forbids `motionDelivery` and `motionTestPartition`.
   It has no Motion pointer to rotate. Keep the Motion pin and registry unchanged and verify Motion on both Pods.
5. Outside a host transition, for a bad graph, restore the retained release using the current generation. For routing or session failures, turn off the flag while keeping full-site forwarding.
   A staged OGSD Game entry becomes inactive. Verify the Motion-only registry and original site on every pod before restoring the previous configuration and images.
   Retain old assets for open tabs and check reload behavior.

## Acceptance matrix

| Local checks with fixtures or simulated services                                                                                                     | Checks requiring an approved lane                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listener comparison, route ownership, cookies, headers, cache, Range, streaming, upgrades, OAuth discovery and MCP routing                           | Both ingress replicas, trusted client IP and region, throttling, actual MCP, silent sign-in, callbacks, old SPA links and cross-tab logout                  |
| Shell browser tests for cold and warm loads, editor remounts, styles, retry, navigation, account changes, popup cancellation and billing focus       | Real Motion and Game editors, input methods, account and workspace propagation, test checkout return and original tab preservation                          |
| Hosted Game discovery, locale hashes, edit and save, preview URL, upload ticket, simulated PUT and confirmation, stale writes and mismatch responses | Both preview origins, play tokens, signed storage host, CORS, downloads, direct and multipart uploads, chat, generation and approved isolated publishing    |
| Local release packing, import map, lazy assets and isolated pointer failure                                                                          | Provenance, archive and reader permissions, old pages after a switch, cold rollback, fixed environment rendering and telemetry isolation                    |
| Local stream and WebSocket forwarding tests                                                                                                          | SSE first byte and disconnect, bidirectional WebSockets, connections over 30 seconds, isolated 3600-second timeout and 100 MiB site / 512 MiB Motion limits |
