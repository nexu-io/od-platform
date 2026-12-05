# Releasing the contract packages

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
provenance.

If the publish job stops after publishing one package, rerun the failed job to reuse the
verified artifacts. The job can continue past an existing package when its intended
dist-tag points to a tarball with identical integrity.
