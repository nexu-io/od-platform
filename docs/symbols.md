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

CI keeps the private intermediate and final stages on the same runner; it does
not upload these files as artifacts or cache entries. The build-export target
must never be published as an image. T2-14 will consume the verified, bound
manifest and its files for upload to Sentry and the separate private symbol
archive (not the public asset archive bucket). No remote storage, upload,
receipt or activation gate is implemented here; ephemeral CI staging is not
durable retention.
