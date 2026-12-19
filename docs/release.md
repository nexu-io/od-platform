# Releasing packages and the gateway image

Release admission also requires [verified artifact provenance](artifact-provenance.md).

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
   Manual publishing uses npm's interactive authentication. Disable provenance explicitly for
   this local publish because provenance requires a supported CI environment.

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
environment. The publish job checks both hashes before using npm trusted publishing with
provenance. The [contract index](contract-index.md#package-release-index-t2-03) binds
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
   `@opendesignai`. The manual publish uses npm's interactive authentication. Provenance
   requires a supported CI environment.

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
checks the tarball hash and publishes with provenance, after archiving the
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
health observation. Check the actual Orbit deployment and observed digest.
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

Orbit cannot condition release creation on the current target settings. **The
operator must confirm and record a configuration freeze for both applications
before dispatch.** Keep the freeze through the final deployment check. If you
cannot confirm the freeze, stop.

1. Confirm `autoDeploy` is explicitly `off` on the gateway's Test and Prod targets
   and on Cover's only target, Test. Pause concurrent registrations. The
   `orbit-test` reader must be able to list targets, releases and deployments
   for both applications.
2. Run [Register production gateway host](../.github/workflows/register-production-host.yml)
   on `main` for one destination. Supply the reviewed main SHA, original production
   build run ID and attempt, and the pulled digest. Keep those inputs identical
   across destinations. Test and Prod share one gateway release.
3. Record the release ID. Once Orbit returns a readable registration receipt,
   the workflow rechecks all targets and scans both deployment histories for that ID. A
   deployment can appear later. Before lifting the freeze, check Orbit again
   for any pending or started deployment and confirm all targets still show
   `off`. Test verification and production approval remain separate steps.

If a check fails or the write outcome is uncertain, **stop and alert the release
owner**. Orbit may have created the release even if the POST timed out or the
workflow could not parse the response. In that case the automated checks
after the POST did not run. Keep the freeze in place and use read-only Orbit
access to look up the application ID, build ID and digest from the error.
If the release exists, record its ID and check both applications' targets and
deployments. If the outcome remains unclear or the records conflict, stop.
Consider a retry only after confirming the release is absent and all targets
remain off. Do not initiate a rollback or promotion without separate approval.

### Coalescing main image publications

Main runs (including main dispatches) share a workflow-level concurrency group
through registration. It retains queued runs, rather than using GitHub's
single-pending replacement: [queue order is not guaranteed](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency),
so an older event or rerun could evict the latest pending commit.

A main push checks the live main ref before composing or building anything.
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
