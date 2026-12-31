# Releasing packages and the gateway image

Gateway releases require [verified artifact provenance](artifact-provenance.md).

The four public npm packages (`contracts`, `shell-sdk`, `dev-runtime` and `create-app`)
set `publishConfig.provenance` to `false`. Pass `--provenance=false` on every publish
command, as both release workflows do. With [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/#automatic-provenance-generation),
npm 11.21.3 can enable provenance automatically even when the manifest disables it.
CI still authenticates with OIDC. New versions no longer show a provenance badge on npm.

The first release of `@opendesignai/contracts` and `@opendesignai/shell-sdk` is
`0.1.0-alpha.0` on npm's `alpha` dist-tag. npm needs both packages to exist before
the owner can configure trusted publishing for them.

## First release

1. Get release owner approval. Use a clean checkout of the reviewed release commit on
   `main`, with the Node version in `.node-version` and the pnpm version in
   `package.json`. Run the release checks and pack the two packages.

   ```sh
   pnpm install --frozen-lockfile
   pnpm check
   pnpm e2e
   release_dir=$(mktemp -d)
   pnpm --filter @opendesignai/contracts pack --out "$release_dir/contracts.tgz"
   pnpm --filter @opendesignai/shell-sdk pack --out "$release_dir/shell-sdk.tgz"
   ```

2. Inspect each tarball's `package/package.json` with `tar -xzOf`. Confirm the package
   names and matching versions, `publishConfig.tag: "alpha"`, and the SDK's exact dependency
   on the contracts version being released.
3. Sign in to the public npm registry with an account authorised to publish under
   `@opendesignai`. Publish the contracts tarball first so the SDK's dependency is available.
   Manual publishing uses npm's interactive authentication.

   ```sh
   npm login --registry=https://registry.npmjs.org/
   npm publish "$release_dir/contracts.tgz" --access public --tag alpha --provenance=false --ignore-scripts
   npm publish "$release_dir/shell-sdk.tgz" --access public --tag alpha --provenance=false --ignore-scripts
   npm view @opendesignai/contracts@alpha version
   npm view @opendesignai/shell-sdk@alpha version
   ```

   Both queries should return `0.1.0-alpha.0`. If the second publish fails, confirm the
   contracts version is available and retry the SDK with the same verified tarball.
   Consumers should install `@alpha` or pin the exact version until the first stable release.

4. In GitHub, create the `npm` environment with required reviewers who can approve releases.
   In the npm settings for **each** package, add a GitHub Actions trusted publisher for
   owner `nexu-io`, repository `od-platform`, workflow filename `release.yml` and
   environment `npm`. Enable direct `npm publish` for both trusted publishers. Remove the
   pre-publication wording from the repository docs once both packages are available.
   [npm trusted publishing](https://docs.npmjs.com/trusted-publishers)

## Later releases

Set both package versions to the same value. Set `publishConfig.tag` in each manifest for
the intended channel. Once the version change is on `main`, a release owner pushes the
matching `v<version>` tag. The [release workflow](../.github/workflows/release.yml) checks
the tag and the commit, runs `pnpm check` and packs both tarballs. Review the versions,
dist-tags and checks in the verify job before approving the publish job in the `npm`
environment. The publish job checks both hashes before using npm trusted publishing.
The [contract index](contract-index.md#package-release-index-t2-03) binds
the verified tarballs to the release commit and is archived on the tag release before publication.

If the publish job stops after publishing one package, rerun the failed job to reuse the
verified artifacts. The shared release rejects reused versions before archiving unless
the exact registry version has identical integrity and prior immutable archive evidence.
After approval, an exact verified existing version is skipped, never published again.
If registry visibility is pending, the job fails closed; retry only the same verified
artifacts once the exact version is visible.

## Releasing `@opendesignai/dev-runtime`

The dev runtime has its own version and uses `dev-runtime-v<version>` Git tags. Its first
release is `0.1.0-alpha.0` on npm's `alpha` dist-tag. Publish it manually once so the package
exists on npm and can be configured for trusted publishing.

### First dev runtime release

1. Get release owner approval. Use a clean checkout of the reviewed release commit on `main`
   after the dev runtime package is ready to publish. Use the Node version in `.node-version`
   and the pnpm version in `package.json`.

   ```sh
   pnpm install --frozen-lockfile
   pnpm check
   release_dir=$(mktemp -d)
   tarball="$release_dir/dev-runtime.tgz"
   pnpm --filter @opendesignai/dev-runtime pack --out "$tarball"
   ```

2. Check the packed manifest for `@opendesignai/dev-runtime` version `0.1.0-alpha.0`,
   `publishConfig.tag: "alpha"`, and an exact `@opendesignai/contracts` dependency. Confirm npm
   returns that exact contracts version and the tarball contains both shell files.

   ```sh
   tar -xzOf "$tarball" package/package.json
   contracts_version=$(tar -xzOf "$tarball" package/package.json | jq -er '.dependencies["@opendesignai/contracts"]')
   npm view "@opendesignai/contracts@$contracts_version" version --prefer-online --registry=https://registry.npmjs.org/
   tar -tzf "$tarball" package/dist/shell/index.html package/dist/shell-meta.json
   ```

3. Sign in to the public npm registry with an account authorised to publish under
   `@opendesignai`. The manual publish uses npm's interactive authentication.

   ```sh
   npm login --registry=https://registry.npmjs.org/
   npm publish "$tarball" --access public --tag alpha --provenance=false --ignore-scripts
   npm view @opendesignai/dev-runtime@alpha version
   ```

   The query should return `0.1.0-alpha.0`.

4. In the package settings on npmjs.com, add a GitHub Actions trusted publisher. Use this
   repository's GitHub owner and repository name, workflow filename `release-dev-runtime.yml`,
   and the existing `npm` environment. Enable direct `npm publish`.
   [npm trusted publishing](https://docs.npmjs.com/trusted-publishers)

### Later dev runtime releases

Set the version and intended `publishConfig.tag` in `packages/dev-runtime/package.json`.
Use a dist-tag such as `alpha` for a prerelease. Once the version change is on `main`, a
release owner creates and pushes the matching Git tag from a clean checkout.

```sh
git switch main
git pull --ff-only origin main
version=$(jq -er .version packages/dev-runtime/package.json)
tag="dev-runtime-v$version"
git tag -a "$tag" -m "Release dev-runtime $version"
git push origin "refs/tags/$tag"
```

Review the verify job before approving the publish job in the `npm` environment. The job
checks the tarball hash and uses npm trusted publishing after archiving the
[contract index](contract-index.md#package-release-index-t2-03) on the tag release. If a publish attempt fails, rerun
the failed job to reuse the verified artifact. The job accepts an existing release when the
intended dist-tag points to a tarball with identical integrity.
[Dev runtime release workflow](../.github/workflows/release-dev-runtime.yml)

## Public artifact boundary

Source maps must stay outside all publishable frontend output directories, including
the shell, independent Motion artifacts and the bundled shell in dev-runtime. Compose,
gateway inventory, archive publication and Motion
installation reject public trees containing a `.map` file (including uppercase suffixes).
The gateway returns `404` with `Cache-Control: no-store` for public source map requests.

Future symbol generation must stage maps separately, outside these public trees, before
inventory or artifact packing. The public asset archive is not a symbol store.

## Studio gateway releases

Each reviewed merge to `main` builds the dedicated Studio image alongside the
ordinary gateway. Each path can succeed independently. A newer main commit
supersedes an older Studio push before publication. A manual
[`studio_source` dispatch](production-app-delivery.md#build-the-dedicated-production-studio-gateway)
still requires the exact current main SHA with all switches off and fails if stale.

After provenance verification and a credential-free smoke test, both paths
for Studio register only a release when `ORBIT_OD_STUDIO_APP_ID` is set at
repository or `orbit-test` environment scope. The registration step requires
the `orbit-test` secret `ORBIT_OD_STUDIO_BUILD_TOKEN`. Retry a failed registration
job to preserve the original build identity. Deployment is manual and separately
approved. No Studio auto-deploy settings change. Unset the app ID everywhere to
stop registration and revert the automatic Studio build PR to stop push builds.

## Registering gateway image releases

The gateway workflow builds and smokes composed images on `main`. Registration
requires the [required asset archive](../deploy/README.md#gr-a-gateway-registration)
completion digest to match the built image. The fixed platform application owns
both Test and Prod targets; one release is registered for both, with production
promotion still requiring Test verification and approval in Orbit. The gr-a
application remains independent for temporary lanes.

| Orbit application | GitHub repository variable         | GitHub environment | Environment secret                      |
| ----------------- | ---------------------------------- | ------------------ | --------------------------------------- |
| Temporary gr-a    | `ORBIT_OD_GRA_APP_ID`              | `orbit-test`       | `ORBIT_OD_GRA_BUILD_TOKEN`              |
| Fixed Test/Prod   | `ORBIT_OD_PLATFORM_GATEWAY_APP_ID` | `orbit-test`       | `ORBIT_OD_PLATFORM_GATEWAY_BUILD_TOKEN` |

Use a composed main dispatch with `register_orbit=true` for gr-a, or
`register_fixed_test=true` for the fixed platform application. Set
`ORBIT_FIXED_TEST_AUTO_REGISTER=true` only after the fixed Test target is healthy
on the bootstrap RC and its Orbit Test target has `autoDeploy: on_release`.
Main pushes then use Orbit's cluster-pull publication endpoint
(`/api/automation/v1/publications`) after smoke and the matching required archive.
The publication explicitly targets `test`, using a build token scoped to this
application and Test. Unlike release-only registration, this contract supports
an artifact source repository distinct from the GitOps repository. Orbit enforces
the target auto-deploy setting, artifact repository, approval and active-operation
lock. Its receipt must identify an unblocked deployment with a generation; the receipt is not a
health observation. The fixed Test job uses the protected `orbit-test` environment
with `deployment: false` for both manual registration and automatic publication.
Neither path creates a GitHub deployment record, even when Orbit queues a request.
HTTP 409 skips publication and receipt upload only for a single Orbit error with
exactly a nonempty message, a UUIDv4 traceId and code `auto_deploy_disabled` or
`target_busy`. Mixed errors and duplicate fields fail. The step summary records the reason.
Other conflicts and HTTP 503 (including `target_busy`) fail the job.
Check the actual Orbit deployment and observed digest.
Manual registration remains release-only, and Prod still requires Test verification
and normal approval. Leaving the variable unset or false keeps main publication off.
If an application ID is unset, its job is skipped. The fixed idempotency key
appends the app ID to the original build ID.

For the initial fixed Test release, dispatch `bootstrap_fixed_test=true` from main
after the new app ID, scoped build credential and pull/observer infrastructure
are provisioned. This skips the normal build and re-verifies the original
immutable gr-a RC archive (source `2274dbfe032efbcfb602c6eb1011eed13a6ee287`,
[successful publish, smoke, archive and registration run](https://github.com/nexu-io/od-platform/actions/runs/48018245129)).
Only a fresh successful archive output of the exact pinned image permits
registration; its original source and build identities are retained.
[Gateway image workflow](../.github/workflows/publish-gateway-image.yml)

### Registering a signed production host

Orbit cannot condition release creation on target settings. **Confirm and record
a configuration freeze for both applications before dispatch.** Pause concurrent
registrations and keep the freeze in place until the final deployment check.
Confirm `autoDeploy` is explicitly `off` for gateway Test and Prod and Cover
Test before dispatch. Recheck these settings and both deployment histories
before lifting the freeze. Stop if any check or the freeze cannot be confirmed.

Run [Register production gateway host](../.github/workflows/register-production-host.yml)
on `main` for one destination. Supply the reviewed main SHA, original production
build run ID and attempt, and the pulled digest. Test and Prod share one gateway
release. Both modes require signature verification, isolated smoke and Test
archival of the same digest. Test verification and production approval remain
separate steps.

- `management_checks=workflow` (default) uses the sponsored `orbit-test` reader
  to check both applications' release histories and targets. It reuses an exact
  release, rejects conflicts and checks targets and deployments after a new
  registration. A failed read stops the job. It never switches modes.
- `management_checks=operator` assigns **all management checks** to the operator
  on the internal network. Complete the preflight below **before dispatch**.
  The runner makes no management reads. It sends one release POST using the
  destination build token and verifies the response. The job summary records
  `management_checks=operator` and the release ID. A successful job still
  requires the manual postflight.

#### Operator checks on the internal network

Use an authorized read-only Orbit CLI session. Record the operator, freeze
window, input SHA, build ID, digest, destination and check results. Use Bash
and jq. Set `N` and `K` to the original build run and attempt, and `D` to the
full `sha256:` digest. Run this before dispatch and again after registration.
Leave `RELEASE_ID` empty for preflight. Set it to the returned release ID for
postflight. The commands print only target settings and matching records.

```bash
set -euo pipefail
gateway=app_3c25fc36b31149c5a31a993e0ab9ba64
cover=app_134d01e0a32c4d94b14ee2371d3410e1
build_id="nexu-io/od-platform:${N:?}.${K:?}"
for app in "$gateway" "$cover"; do
  orbit apps get "$app" | jq -e --arg app "$app" '
    select(.app.id == $app and (.app | has("archived_at")) and .app.archived_at == null) |
    [.targets[] | {app_id, environment_id, autoDeploy: (.config_json | fromjson | .autoDeploy)}]'
  for kind in releases deployments; do
    offset=0
    while true; do
      if [[ "$kind" == releases ]]; then
        page=$(orbit releases list "$app" --query limit=100 --query "offset=$offset")
      else
        page=$(orbit deployments list --query "appId=$app" --query limit=100 --query "offset=$offset")
      fi
      count=$(jq -er --arg app "$app" --arg kind "$kind" '
        .items | select(type == "array" and length <= 100 and all(
          .app_id == $app and
          (if $kind == "releases" then
            (.build_id | type == "string") and (.digest | type == "string")
          else (.release_id | type == "string" and length > 0) end))) | length' <<< "$page")
      jq --arg kind "$kind" --arg build "$build_id" --arg digest "${D:?}" --arg id "${RELEASE_ID:-}" '
        .items[] |
        if $kind == "releases" then
          select(.build_id == $build or .digest == $digest) |
          {app_id, id, build_id, digest, source_sha, available}
        else
          select($id != "" and .release_id == $id) |
          {app_id, id, release_id, environment_id, status}
        end' <<< "$page"
      if (( count < 100 )); then break; fi
      offset=$((offset + 100))
    done
  done
done
```

1. **Before dispatch**, require exactly gateway Test and Prod and Cover Test.
   All three targets must belong to the expected app and show `autoDeploy`
   explicitly set to `off`. Check every page of both release histories. Expect
   no match on build ID or digest. If the pair already exists, stop and
   reconcile it. A partial match or duplicate is a conflict. Never submit
   another POST to investigate a match.
2. **After registration**, repeat the target checks and require exactly one
   matching available release on the selected app. Verify its ID, build ID,
   source SHA and digest against the receipt and inputs. Neither application's
   deployment history may reference that release ID, regardless of status.
   A deployment can appear later. Check again before lifting the freeze.
3. **On a failed or incomplete check, stop and alert the release owner.**
   If the POST times out or the response is unreadable, the release may exist.
   Keep the freeze. Use the same read-only lookup by build ID and digest,
   then repeat with any matching release ID to check both deployment histories.
   Never retry while the result is uncertain. Consider a retry only after
   confirming absence and all three targets remain off. Rollback and promotion
   require separate approval.

### Coalescing main image publications

Main runs (including main dispatches) share a workflow-level concurrency group
through registration. It retains queued runs, rather than using GitHub's
single-pending replacement: [queue order is not guaranteed](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency),
so an older event or rerun could evict the latest pending commit.

The ordinary gateway path checks the live main ref before composing or building anything.
Superseded runs do only this lightweight check and report the observed successor
SHA only after confirming it is a descendant; an unavailable or inconsistent
ref/compare result fails closed. No build, symbol upload, archive, smoke or
registration follows a skip. A build
that has started is not canceled. After its smoke and archive, a second ref
check skips the Test request if main has advanced. A request already admitted
is allowed to finish. Because the lock spans both checks and the request, a
newer workflow cannot register and then be overwritten by an older guarded push.
Continuous main pushes faster than build and smoke can defer registration
until main settles.
Manual release-only dispatches and bootstrap retain their existing behavior.
Do not rerun pre-guard historical workflows after migration.

After an accepted fixed Test publication, the registration step emits a
`Fixed Test publication receipt: <JSON>` log and uploads
`fixed-test-publication-<runId>-<runAttempt>` containing
`fixed-test-publication-evidence.json` (schema 1). Its fields include the exact
`sourceSha`, `buildId` (repository, run and attempt), `buildUrl`, artifact digest,
Orbit release and deployment IDs, generation, status and UTC `registeredAt`.
Match the run ID, attempt, source SHA and digest before using a receipt.
A skipped attempt has no receipt. Never reuse an earlier attempt's artifact.
Orbit's release/deployment record remains the durable source after Actions
artifacts expire. The receipt proves registration, not deployment health. If
artifact upload fails, inspect the logged receipt and Orbit before rerunning a
registration job.

For delivery metrics, trust receipts only from the publication workflow
(`publish-gateway-image.yml`), main push runs of this repository; verify the
run/attempt, source SHA and fixed Test app ID match the artifact and receipt.
Select the earliest accepted Test receipt (sort by registration time, then
generation) whose
`sourceSha` equals or descends from the merged commit on main (use
`git merge-base --is-ancestor <mergedSha> <sourceSha>` with complete history).
Attribute that commit to the receipt's source, run, digest and registration time,
not the skipped run's completion time. A green registration job alone is not
evidence of a publication: its request step may have been skipped. A commit
with no covering receipt is still pending or failed, not delivered.

Contract candidates remain independent, triggered by successful main CI for
each eligible producer index change, and retain their exact source CI,
candidate and consumer receipt identities. Tag/npm releases are unchanged.
Sentry symbols and immutable assets are generated for each image actually built.
