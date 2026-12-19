# Shared Game Test window

## Contract for infra/apps

### Common Test values

Use a dedicated gateway for `https://apps.open-design.powerformer.net`.
Apply these values to both replicas and choose exactly one mode below.
Keep fixed Test, lane and production targets unchanged.

Start with this private `products.json`. Keep the two service URLs, diskless
Motion, the Game delivery entry and partition, service paths and session name.
Omit fixtures, `gameCatalogueOwner` and isolated cookie overrides. Locale,
links and telemetry follow the existing registry rules.

```json
{
  "products": [
    {
      "name": "motion",
      "serviceUrl": "http://openmotion-cover-api.openmotion.svc.cluster.local",
      "features": { "diskless": true }
    },
    { "name": "game", "serviceUrl": "http://opengame-api.opengame.svc.cluster.local" }
  ],
  "appDelivery": ["game"],
  "gameTestPartition": "game-mount-shared-test",
  "services": { "product": "/motion-api", "auth": "/auth" },
  "sharedSessionCookies": { "motion": "omm_session" },
  "defaultLocale": "zh-CN",
  "home": "/motion/explore",
  "links": { "mcpSetup": "/motion/mcp-setup" }
}
```

```ini
OD_DEPLOYMENT_ENV=test
OD_GAME_STORAGE_ORIGIN=https://refly-test-opengame-cas-186593931982.s3.us-east-1.amazonaws.com
OD_PRECONNECT_ORIGINS=https://cover-motion-preview.powerformer.net
OD_POINTER_DDB_ENABLED=1
OD_POINTER_DDB_TABLE=refly-test-od-release-pointers
OD_POINTER_DDB_REGION=us-east-1
OD_APP_ARCHIVE_PREFIX=app-releases/test/
OD_ASSET_ARCHIVE_BUCKET=refly-test-od-gateway-assets-186593931982
OD_ASSET_ARCHIVE_REGION=us-east-1
```

- Set `OD_REGISTRY_PATH` to the rendered registry, `OD_SHELL_DIR` to the
  matching shell and `OD_RELEASE_DIGEST` to the pinned image digest.
- Use the Test archive reader through web identity and a separate pointer
  reader (`OD_POINTER_DDB_READ_ROLE_ARN`). Check the archive and isolated
  pointer grants before activating either package.
- Omit `OD_MOTION_STORE`, `OD_APP_STORE`, `OD_PR_PREVIEW_CONFIG`,
  `OD_OGSD_GAME_MOUNT`, `OD_GAME_SIGNING_*`, `OD_GAME_MODEL_PREVIEW_ORIGIN`
  and `OD_PROD_APP_DELIVERY`.

### Seven-step rehearsal only

Add `"motionDelivery": "import-map"` and
`"motionTestPartition": "motion-mount-shared-test"` at the registry root.
Verify [both Test readers](test-app-release.md#test-motion-archive-rehearsal)
even for B and pass-through. Start with direct ingress and these gateway values.

```ini
OD_TEST_SITE_HOST=apps.open-design.powerformer.net
OD_SHELL_CSP_REPORT_ONLY=1
OD_PROD_FULL_SITE=0
OD_PROD_MOTION_MOUNT=0
OD_PROD_GAME_MOUNT=0
```

- Also set `OD_PROD_PROXY_CHAIN` to the verified socket-first Test CIDR
  groups per the [proxy contract](production-site-routing.md#proxy-contract).
  For Test ALB behind Cloudflare, use the verified ALB group first and the
  Cloudflare group second, separated by a semicolon. Confirm XFF on both Pods.
- Remove every variable in the legacy block below and all
  `OD_GAME_FULL_SITE_*_CIDRS`. Set probes to `/healthz` and `/readyz`.
- Retain the direct OpenGame ingress target independently of the gateway.
  Follow the [switch matrix and external recovery steps](production-site-routing.md#rehearsal-on-the-ordinary-test-host).

### Legacy overlay only

Omit the rehearsal host, site switches, proxy chain and both Motion archive
fields. Keep Motion packaged. Platform owns `OD_GAME_TEST_OVERLAY` under the
[temporary Game mount](../registry/temporary.json). Absent or `0` leaves the
existing deployments alone. Only `1` enables both stages. Remove this
configuration at handback, by 2027-01-20 at the latest. A partial overlay
fails startup.

```ini
OD_GAME_TEST_OVERLAY=1
OD_EXIT_ORIGIN=https://apps.open-design.powerformer.net
OD_MOUNT_BASE=/motion
OD_SERVICE_PREFIX=/motion/_svc
OD_SHELL_ASSET_PREFIX=/motion/_shell
OD_GAME_SERVICE_URL=http://opengame-api.opengame.svc.cluster.local
OD_GAME_FULL_SITE_URL=http://opengame-api.opengame.svc.cluster.local
```

- Supply reviewed, separate comma-separated IPv4/IPv6 CIDRs with nonzero prefixes for
  `OD_GAME_FULL_SITE_ALB_CIDRS` and `OD_GAME_FULL_SITE_CLOUDFLARE_CIDRS`.
  Omit `OD_GAME_FULL_SITE_TRUSTED_PROXY_CIDRS`. Restrict inbound access to the Test ALB and probes.
  Verify the socket peer is the ALB and the last two XFF entries are client and Cloudflare.
  A conflicting CF-Connecting-IP or invalid chain returns 400. Game receives a single
  verified IP in XFF and X-Real-IP. Its existing two-hop resolver selects that single
  entry. Keep the original direct route compatible. No ingress-nginx hop.
- Leave CSP overrides unset for the generated per-document Report-Only policy.
  Check any independently enforced policy in the browser. Match `connect-src` to the
  actual virtual-hosted Test S3 PUT and GET origins and `frame-src` to the corresponding
  preview in the [overlay settings](../registry/game-test-overlay.json) and
  [Game registry](../registry/game-mount.json). Preserve the existing Game preview
  at `https://preview.open-design.unsafe.powerformer.net`. Motion requires
  `https://cover-motion-preview.powerformer.net` on the cover API, restricted to preview
  paths without credentials. Confirm both previews allow the exact parent and validate CORS.
- Only exact GETs to `/motion/_shell/healthz` and `/motion/_shell/readyz` bypass the
  public host and IP checks for local probes. Use the latter for gateway readiness.
  The old unmounted gateway used `/readyz`. Change probes with the mount and restore
  them together. In this mode root `/readyz` passes to Game and may serve HTML.
  Verify Game independently at `/api/health/ready`. Readiness alone proves no graph.

### Mounted Motion session checks

On entry or after silent sign-in, the mounted shell can align Motion to Game's active
workspace once. The session probe offers `canSwitchWorkspace: true` only when both
`/auth/me` responses have the same `user.appUserId` and exactly one Motion membership
matches the host's active `externalWorkspaceId`. The shell posts `{"target":"game"}` to
`/motion/_svc/motion-api/account/workspaces/switch`. The gateway resolves the local
workspace ID again and verifies both sessions after switching. The shell checks the
pair again before reading the account summary or opening a project. A missing hint
preserves the manual flow. Live editor checks and account mismatches never trigger
an automatic switch. If account repair still yields a different account or workspace,
the user can sign in explicitly or switch the host account. A verified repair notifies
open Game documents so they reload and request paired billing again.

## Prepare before the three-hour slot

All times are engineering estimates. Allow separate approval and queue time. Get explicit
approval for each shared Test action and its reversal. Stop on changes to unrelated
hosts, admission, certificates, shared services or any production uncertainty.

1. **Host, 15–30 min.** Reuse a reviewed main Test remote digest containing this change
   or request [Publish gateway image](../.github/workflows/publish-gateway-image.yml) at
   current platform main with only `compose_motion`, `test_remote_host` and
   `register_fixed_test` true and mandatory asset archival. This workflow requires fixed
   Test **registration**. Confirm it is approved, automatic deployment is off and the
   serving digest will stay pinned. Otherwise stop and obtain an approved build path.
   The manual run registers a release without deploying it. Verify the
   `gateway-release.yml` attestation, archived digest, smoke result, platform SHA,
   [Motion pin](../compose/motion-pin.json) and host verification. Ordinary images omit
   the descriptor. Have infra register the digest on the dedicated Test target through
   its approved path. Release IDs are application-specific. Never retag or deploy the
   fixed or lane target.
2. **Game, 10–25 min per build.** Retain two distinct approved compatible signed graphs.
   Dispatch [Build signed fixed Test App](../.github/workflows/build-test-app.yml) on
   platform main with `app=game` and the exact reviewed 40-character tip from
   `git ls-remote --exit-code https://github.com/nexu-io/opengame.git refs/heads/main`.
   If the [registered branch](../registry/test-app-builds.json) advances before the
   workflow checks it, review the new tip before retrying. Stop if the ref disappears.
   Retain an already attested fallback from when its source was eligible. Record both
   builder SHAs, source SHAs, workflow runs, versions and descriptor hashes.
3. **Stage, 10–20 min.** Keep ingress direct. Bring up the isolated API and gateway,
   check egress and reader access, and extract all of `/app/shell` from each replica.
   Match the two `.od-motion-host.json` SHAs and fingerprints to the build evidence.
   Use the rendered registry, protected local store and each signed `app-release`
   artifact. Use the [App publisher session](test-app-release.md) only for archive.
   In Bash, run the last two commands for each graph and record each version.

```bash
set -euo pipefail
cli=scripts/releases/motion-release.ts
scope=(--app game --environment test --store "$STORE")
site=("${scope[@]}" --registry "$REGISTRY" --game-test-partition game-mount-shared-test)
hosts=(--host "$SHELL_A" --host "$SHELL_B")
ddb=(--table refly-test-od-release-pointers --region us-east-1)
version=$(node "$cli" install "${scope[@]}" --artifact "$ARTIFACT")
node "$cli" archive "${site[@]}" "${hosts[@]}" --source "$PRODUCT_SHA" --builder "$BUILDER_SHA" --to "$version"
```

4. **Pointer, 5–10 min.** Verify both archive read-backs, local receipts and both Pods'
   access. Switch to the approved Test pointer publisher. Capture current state and audit
   for `test#game-mount-shared-test` only. Use generation `0` and selection `b4` only
   for a confirmed new key. Use observed generation and selection otherwise.
   Set NEXT and FALLBACK to the two approved versions. Stop on any conflict and re-read.
   Keep the two graphs, audit and receipts through recovery.

```bash
node "$cli" status "${site[@]}" "${ddb[@]}"
node "$cli" activate "${site[@]}" "${ddb[@]}" "${hosts[@]}" \
  --expect-generation "$GENERATION" --expect "$CURRENT" --to "$NEXT" --fallback "$FALLBACK" \
  --actor "$OPERATOR" --reason "$CHANGE" --approval "$APPROVAL"
node "$cli" status "${site[@]}" "${ddb[@]}"
node "$cli" check-hosts "${site[@]}" "${ddb[@]}" "${hosts[@]}"
```

## Cut in last and return the site first

1. **Freeze and Game, 10–15 min.** Record current releases, Pod digests, rules,
   generation and direct baselines. Drain pending publications and confirm owners,
   rollback approvals, Test accounts and sandbox callbacks. Game verifies all three
   candidate images, migration and direct readiness before any routing change.
2. **Private readiness, 5–10 min.** Check both gateway probes on each Pod, Motion API,
   registry, descriptor and pointer. Confirm no mixed versions and a ready direct
   fallback. Use the approved trusted path for application requests.
3. **Ingress, 5–10 min.** Infra switches only the ordinary Game host to the dedicated
   gateway with the direct rule retained. Verify host, TLS, Access, target health,
   real IP and rate-limit buckets for two clients. Compare all unrelated rules.
4. **Smoke, 10 min, then QA for 60–90 min.** Check root, legacy links, Game auth,
   assets and sandbox payment return against the direct baseline. Check `/motion`,
   `/motion/_svc/api/motion/runtime-config`, `/motion/_shell/__od/registry`,
   `/.well-known/oauth-authorization-server/motion/_svc` and
   `/.well-known/oauth-protected-resource/motion/_svc/mcp` including issuer and MCP.
   Confirm two fresh HTML GETs for `/studios/game` and an editor link bind the expected
   version and generation. Verify lazy assets, `/api/game/games/runtime-config`,
   writes and paired billing under `/motion/_shell/game/api/game/`. Exercise login,
   silent callback, switch, logout and mismatched identities. Only Motion sees
   `omm_*` scoped to `/motion`. Check preview isolation, signed PUT, multipart,
   confirmation, Range and ETag. Test SSE first event and cancellation, WS frames
   both ways and uploads over 30 s. Verify ALB idle limits separately from the
   gateway's 10 s Game connect, 3600 s Game idle and 30 s mounted header deadlines.
5. **Restore, reserve 35 min.** Stop for identity leakage, drift, migration uncertainty,
   persistent errors or shared impact. Infra restores direct routing first (5–10 min)
   and verifies real traffic and health. Game restores its saved releases (10–15 min)
   with migration compatibility confirmed. Restore the isolated pointer if needed
   using fresh status, generation, selection and rollback approval (5 min).
   For an existing simple state reactivate its saved versions. For a saved rollout
   restore its reviewed state with `set-pointer --pointer` and the latest generation.
   A new key stays isolated on approved graphs with audit intact. Never write `b4`
   or delete the key. For a graph-only incident with routing healthy, activate the
   retained fallback using the same checks. Drain the dedicated deployment, remove
   overlay inputs together, reconcile temporary access and verify original probes,
   both previews, fixed Test and lane baselines before unfreezing (5 min).
   Old mounted tabs may need a fresh navigation after direct routing returns.
