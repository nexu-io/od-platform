# Releasing packages and the gateway image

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
verified artifacts. The job can continue past an existing package when its intended
dist-tag points to a tarball with identical integrity.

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

The gateway workflow builds and smokes composed images on `main`. To register a release
in Orbit, explicitly opt in with `register_orbit=true` on a composed main
dispatch with the [required asset archive](../deploy/README.md#gr-a-gateway-registration). The test application is registered
first after smoke and archive completion. Production registration requires a successful test registration and
uses the same source SHA and image digest. Orbit registration makes the release available
for a later deployment request.

| Orbit application | GitHub repository variable         | GitHub environment | Environment secret                      |
| ----------------- | ---------------------------------- | ------------------ | --------------------------------------- |
| Test              | `ORBIT_OD_GRA_APP_ID`              | `orbit-test`       | `ORBIT_OD_GRA_BUILD_TOKEN`              |
| Production        | `ORBIT_OD_PLATFORM_GATEWAY_APP_ID` | `orbit-production` | `ORBIT_OD_PLATFORM_GATEWAY_BUILD_TOKEN` |

If a repository variable is unset, its registration job is skipped. The test idempotency
key remains the build ID. The production key appends the production application ID to the
same build ID. Each job records its release ID and image digest in its step summary.
[Gateway image workflow](../.github/workflows/publish-gateway-image.yml)
