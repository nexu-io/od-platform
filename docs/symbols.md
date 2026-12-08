# Final JavaScript symbols

Build Motion's package with the source-map-enabled pin in `compose/motion-pin.json`.
Keep the exact tarball and `.artifacts/motion-package-sourcemaps/` from that build together
in private staging. Never pack the latter into the npm package or upload it as a public
GitHub Actions artifact. Compose checks every package JS and map SHA-256 receipt and
uses the private maps as bundler inputs. With a checkout, `--motion-dir` finds the
package maps automatically. With a tarball, place the directory
`motion-package-sourcemaps/` next to it or pass `--package-maps <directory>`.
The previous-Motion compatibility fixture alone may use `--legacy-package-maps`
with a separate B4 output; its sources are the legacy JS, not original TSX.

Shell, composed B4, import-map host shared modules, and independent Motion builds
use Rolldown hidden maps. Its `postBanner` and `postFooter` hooks register Sentry
Debug IDs before final chunk hashing, after minification, and shift mappings with
the banner. IDs are fresh per build/chunk, even when generated code is identical
but original mappings differ. Consequently a rebuild is a new immutable asset
graph; take the JS and maps from one build, not two supposedly identical builds.
No runtime file is rewritten after hashing. The locked Sentry CLI 2.58.6 checks
injection idempotence against the private copy; all hashes must remain equal.
Generated-only facades have an explicit empty map and `generated` owner.

The private staging directory is a new build-specific directory under the repository’s
`.compose/.symbols-<output-name>/` (or a new absolute
`--symbols-dir` for the shell or `--remote-symbols-dir` for an independent release). It contains exact final JS, matching hidden
maps and `manifest.json`: Debug ID, JS/map SHA-256, immutable URL after binding,
owner (mixed for multiple owners), source repo refs and the release tuple.
Source paths are normalized to repository-relative `app:///` URLs.
No private stage files are included in public outputs or the runtime image.
The source-map fail-closed public boundary remains in effect.

Independent Motion's composition binds its manifest to the final content-addressed
release version. The host's manifest deliberately stays unbound until its actual
gateway image digest is known. Both runtime image and private symbols are
exported from the same Docker build graph using `deploy/gateway-build.json`.
The publication job extracts the public shell from the digest-addressed image
and binds only after matching all final JS bytes against staging.

```sh
node scripts/bind-symbols.ts <private-stage> <public-shell> sha256:<image-digest>
# Optionally add a known snapshot ID as the fourth argument.
```

The release is `shell@sha256:<image-digest>` or `motion@<release-version>`;
snapshot IDs are separate tags and may be added when the snapshot is known.
An unbound local shell stage has a build ID but no invented image release.
Binding refuses another digest for an already bound build.

## Upload receipt and advisory release check

CI keeps the private intermediate and final stages on the same runner. The
build-export target must never be published as an image. The gateway publication
workflow uploads symbols after the image digest is known and before registration.
The existing post-build image/JS consistency check remains a build integrity
check; only receipt creation, upload and receipt verification are advisory.
The uploader uses Sentry CLI 2.58.6 installed from the frozen pnpm lockfile
before requesting AWS credentials or passing Sentry credentials (no reinjection
or rewriting; waits for upload processing). Set the repository secrets `SENTRY_ORG`, `SENTRY_PROJECT`, and
`SENTRY_AUTH_TOKEN` only after the hosted shell Sentry project and an upload token
have been configured. Both hosted Motion and shell errors belong to that shell
project; standalone Motion keeps its own project. Missing credentials are reported,
not treated as successful uploads. Pull-request CI does not use them.

```sh
node scripts/publish-symbols.ts --stage <private-stage> --public <public-dir> \
  --receipt <private-receipt.json> --product shell --digest sha256:<image-digest> \
  --source <platform-commit> --motion-source <motion-commit-or-none> \
  --sentry-upload --bucket <private-bucket> --attempt <run-id.attempt>
```

For an independent Motion release use `--product motion`, its content digest
(without `sha256:`), Motion source commit, and artifact `files/` as the public
directory. Use the lockfile-installed shell CLI binary (or explicitly supply its path
with `--sentry-cli`). The same script runs without real uploads in the independent Motion CI
smoke test. Add `--snapshot <id>` when known; the snapshot IDs belong to the
manifest's tag metadata, never to the Sentry release name. Runtime event tagging
is handled separately. The receipt embeds the verified manifest, its SHA-256,
the upload status and the SHA-256 of the archived compressed symbol set. A bad
or missing manifest/map yields a failure receipt instead of uploading unverified
files. Upload output is suppressed to keep original sources and paths out of
public CI logs. Do not put the stage, receipt or archive in an Actions artifact.

Test-account CI uses the private `refly-test-od-symbol-archive-186593931982`
bucket, not the gateway asset archive. Objects are immutable per release and
publication attempt:

- `releases/<product>/<digest>/<run-id.attempt>/symbols.tar.gz`: exact private
  JS, maps and bound manifest.
- `receipts/<product>/<digest>/<run-id.attempt>/receipt.json`: metadata and
  outcomes, including failed verification attempts when storage is available.

The bucket blocks public access, uses encryption, TLS and versioning. The
publisher may only create objects conditionally. Both CI roles are scoped to
the exact reusable publisher/registration workflow. The Orbit test registration
job has a separate receipt-only read role; the runtime gateway has no symbol
permissions. The bucket policy denies other writers, unconditioned writes,
unauthorized reads, and direct version deletion. Test administrators can retrieve
private evidence or retire it after GC determines eligibility. Current versions do **not** expire by object age. When the asset GC
(O-16) establishes that a release can no longer load or be activated, its
operator can retire the associated objects with delete markers (never delete
versions directly). Noncurrent versions remain retrievable for at least 30
days after retirement. Until that GC is implemented, keep current versions
indefinitely. This avoids deleting symbols for a long-lived active release.

D37 is advisory: publication, test registration and independent release
activation emit warning codes when a receipt is missing, the map/manifest
does not match, required metadata is absent, or Sentry/private archiving has
not succeeded. GitHub job summaries record the digest and warning codes;
the registration job reads the attempt-specific private receipt and checks
the manifest hash reported by the publication job. Independent activation
records the warnings in its pointer audit. Other release, compatibility and
public-asset safety checks still apply. No new production storage, registration
configuration or deployment is enabled by this change.
