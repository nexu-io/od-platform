# Independent Motion releases

Release admission also requires [verified artifact provenance](artifact-provenance.md).

B4 is the default for every registry. An environment can opt in with
`"motionDelivery": "import-map"` and an enabled Motion product. Build the shell with
`--mode remote` for this environment. It includes the pinned B4 mount as a rollback target
and exports the same React, renderer, Router, contracts, and SDK modules the shell uses.

## Build and stage

Use the same Motion package tarball accepted by B4, its [private package maps](symbols.md),
and identify the Motion source commit.
The `remote` mode builds both the shell and the independent release. Use `artifact` mode
for subsequent Motion releases. It builds the independent artifact without rebuilding
the shell. Both modes also accept `--motion-dir` with a built Motion package.

```sh
pnpm compose:motion --tarball "$MOTION_TARBALL" --package-maps "$MOTION_PACKAGE_MAPS" --mode remote \
  --out-dir .compose/remote-shell --artifact .compose/motion-release --source "$MOTION_SOURCE"
```

The artifact contains `release.json` and `files/`. The descriptor records the source
commit, a content-addressed release ID, the mount manifest, used shared specifiers and
their peer ranges, file hashes, and startup resource graphs. The shell's
`.od-motion-host.json` records its versioned ESM exports, capability offers and shared asset hashes under a
single fingerprint.
CI builds and uploads both descriptors and the independent files from the pinned Motion
package. The pinned artifact's Explore startup budget is 100 static JavaScript modules
and 640,843 gzip bytes. The byte ceiling comes from the independent build before the
Explore optimization. CI also checks the Explore and Editor startup graphs stay separate.
Each environment's release operator installs and activates a validated artifact.
Set [`OD_RELEASE_BUILDS`](artifact-provenance.md#app-descriptors) from the approved main build.

```sh
version=$(node scripts/releases/motion-release.ts install --store "$OD_MOTION_STORE" \
  --artifact .compose/motion-release)
node scripts/releases/motion-release.ts activate --store "$OD_MOTION_STORE" \
  --registry "$OD_REGISTRY_PATH" --host .compose/remote-shell \
  --environment local --expect-generation 0 \
  --expect b4 --to "$version" --actor "$OPERATOR" --reason "$CHANGE_REFERENCE" \
  --approval "$APPROVAL_REFERENCE"
```

Pass `--symbol-receipts-dir <private-directory>` to `activate` or
`set-pointer` after obtaining each target's private upload receipt from the
symbol archive (name it `<release-version>.json`). The CLI compares release
identity, source, Debug IDs and JS hashes against the installed artifact.
Missing receipts, metadata, mismatches and incomplete uploads are advisory;
the pointer change's `symbolWarnings` audit field records any warnings without
blocking activation. B4 uses the shell publication's receipt rather than a
separate Motion release receipt. See [symbol uploads](symbols.md).

Pass one `--host` for each serving remote-capable shell build during a rollout.
The CLI checks the mount and capability offer for the environment, declared dependency
ranges against each host, and the installed file hashes before moving the pointer.
If the
current generation differs from `--expect-generation` or selected variant differs from `--expect`, reread it using the `status` command and confirm
the intended change. Use `activate` with the retained release ID for a rollback to that
release or `--to b4` to select the packaged Motion. The pointer and its audit history
are updated in one rename. Every successful v2 mutation advances generation,
including a rollback. A stale generation cannot update a pointer even if the
selected release has returned to its old value. A process interrupted while holding the write lock can
leave `.pointer-lock`. Confirm no writer is active before removing the directory.

## Schema v2 and migration

Use an isolated directory per environment and app. For the #104 Motion CLI,
`status --store <directory> --environment <name>` returns the v2 record even
when the persisted file is schema 1. File-store read-only commands may omit
`--environment`; writes require the explicit scope. Set `--expect-generation` from that read.
After upgrading every reader and stopping old writers, use
`migrate --store <directory> --environment <name> --expect-generation <n>`.
The format-only migration can be reversed using `rollback-migration` with the
same options before any v2 write; afterwards a rollback must be a new
generation to preserve audit history.

`set-pointer` takes the same registry, host, actor, reason, approval and
generation options as `activate`, plus `--pointer <json-file>` containing the
v2 release state (stable, candidate, emergencyFallback, rolloutId, weight,
kill, rules, hostFingerprint, approval). Host evidence and approval are
computed from the CLI arguments, not trusted from the file. Candidate
metadata is staged only; the #104 gateway selects stable or emergency on kill.
The host cohort must be approved again through a new generation when changed.
The DynamoDB adapter is code/unit-test only: optional CLI `--table` and
`--region` select it for management operations, using the scoped key and local
artifact directory. No live table or deployment wiring is provided.

See [ADR 0001](adr/0001-app-release-pointer.md),
[ADR 0002](adr/0002-pointer-storage.md), and
[ADR 0003](adr/0003-pointer-cas-audit.md) for the storage contract and constraints.

## Rolling gateways

Archive the complete shell asset sets before admitting a new shell build.
In-flight documents can come from either build and individual asset requests
can reach any gateway. Every gateway must be able to read the archive.

Run `check-hosts` against the staged shell directories before the rollout.
Include a `--retained-host` for every disabled build whose documents are still
supported. Use the same inventory when activating a Motion release. The offline
CLI checks the original shared asset URLs and bytes in each supplied host's
`assets/` directory; it does not read the archive. It also checks that the active
Motion release can mount against each serving shell. Keep this check intact:
if a host's on-disk assets do not cover the shared graph, do not activate an
independent Motion release across that cohort until an archive-aware preflight
has been reviewed. Verify deployed archive access separately.

```sh
node scripts/releases/motion-release.ts check-hosts \
  --store "$OD_MOTION_STORE" --environment local --registry "$OD_REGISTRY_PATH" \
  --host "$CURRENT_SHELL" --host "$NEXT_SHELL" --retained-host "$PREVIOUS_SHELL"
```

## Serving and retention

Give every gateway a read-only view of the same store through `OD_MOTION_STORE`. The
operator uses a writable view on a filesystem with atomic directory creation and rename.
During rolling gateway updates, keep the previous shell's entire hashed asset graph
in the archive as well as every active or previously active Motion directory in the store. Keep the Motion store
configured while serving B4 so older import-map documents can still download their files.
The release commands never delete installed versions.

The document binds the exact Motion release and shared shell exports before the first
module. On Explore and Editor, the gateway preloads the shared modules that the release
declares and their direct static dependencies listed in the host's fingerprinted
`startup` metadata. The host build excludes shell imports and omits this list if it exceeds
10 hints or 32 KiB gzip. Explore also preloads the rest of its static graph when that takes
at most two additional requests. With no `startup` list, older hosts keep their previous
behavior of up to three shared module hints on Explore only. The independent artifact groups
Explore-only static modules and keeps modules used by other routes separate. Remote-capable
shell builds keep packaged startup HTML and CSS in the document startup data. The initial
shell JavaScript carries the fallback mount manifest and its header presentation flag.
Shell navigation
reuses the document's binding and keeps the mount and unmount lifecycle. Missing or
incompatible metadata falls back to B4. Module failures show the release ID prefix and
offer a full reload because the browser can cache a failed module resolution.

Serve `/__od/motion/<sha256>/*` on the shell origin with the gateway's MIME types and
immutable caching on successful files. Keep misses uncached. Honor the document's CSP
with the gateway-added import-map script hash when using hash-based CSP. An edge-owned
CSP must allow that hash and same-origin scripts and styles. Keep document and
`/__od/registry` caching policy separate from immutable ESM. Session routes and product
APIs continue using the environment's existing gateway configuration.

## Additional App management (local/Test)

For registered hosted builds, follow the [fixed Test App release procedure](test-app-release.md).
It covers the signed producer, archive upload and verified pointer switch.

The management adapter also accepts `--app <name>` (default: `motion`).
For a non-Motion app, use its own store directory, an enabled registry entry
and explicit `--environment local` or `test`. The artifact manifest must name
that app. `pack` reads `.vite/<name>.json`; route hints for non-Motion apps use
the default module graph. The first `activate` requires `--fallback <release-id>`;
both targets must be installed, hash-checked and compatible with every supplied
host. Subsequent activations retain the previously approved fallback unless
explicitly changed. `set-pointer` likewise requires immutable targets, not B4.
Legacy migration is Motion-only. Symbol receipts for other apps are not yet
supported. These operations stage management state; they do not enable an app
reader or change the deployed gateway registry.

For additional App serving, enable the names in the Test registry's
`appDelivery` array (distinct enabled non-Motion products). The fixed Test
gateway must have its dedicated pointer reader configured and
`OD_APP_STORE=<read-only-root>` must contain each App's isolated directory,
`<app>/releases/<version>/{release.json,files/}`. Use the corresponding App
directory as `--store` in the management CLI. Its remote-capable shell must
have the approved host metadata. Non-Motion assets use
`/__od/releases/<app>/<version>/<file>`. A document binds all selected graphs
in one import map and each App's release script carries its observed generation.
DynamoDB-backed App pointers (including Motion) share a two-second background
refresh and a hard five-second lease measured from read start. Reads are
strongly consistent; lower generations and conflicting same-generation
contents cannot renew a lease. The first document after cold start or idle
may wait for a bounded refresh. On a failed read, an existing lease may be
used until expiry. An expired Motion rollout or known kill may use only its
separately validated emergency fallback, not an arbitrary stale stable or
candidate graph. An expired ordinary Motion pointer or any expired non-Motion
pointer yields 503 when its graph is required. If the fallback was unavailable
when validating the last confirmed pointer, Motion also fails closed with 503.
A confirmed newer revision invalidates the previous snapshot before graph
validation. No unapproved packaged graph is substituted for other Apps. On other App documents, an unavailable binding prevents
loading that App without disabling the available ones. The legacy Motion
file pointer behavior, including its B4 fallback, is unchanged.

Candidate selection on each new document applies kill first, then requires
effective statistics consent and a verified subject. Internal account or
country allowlist matches select the candidate before percentage. Otherwise
SHA-256 of the JSON array `[rolloutId, subject.kind, subject.id]` supplies a
big-endian unsigned 32-bit bucket; its fraction is compared with the integer
weight divided by 100. Account and visitor subjects inhabit distinct
namespaces. Changing weight alone never moves admitted subjects out when
raising it; a guard must set kill to stop targeted cohorts as well as
percentage cohorts. A candidate graph must pass the same independent host
and version validation as the baseline. Invalid candidates leave only the
validated baseline available.

The gateway's Test-only `releaseAudience` injection boundary accepts
verified effective consent, an account (preferred if verified signed in) or
visitor subject, and optional trusted targeting attributes. The resolver is
called lazily at most once per full document; DNT/GPC and missing, failed or
unconfigured authority leave only the stable or kill fallback selection.
Do not infer identity, internal eligibility, country eligibility or consent
from arbitrary request headers or cookies. The fixed Test executable does
not yet have a shared actual-user consent/identity authority; its existing
synthetic consent rehearsal is intentionally not reused as one. Enable
candidate admission only after an approved authority is wired, and verify
both replicas against the same authority and committed pointer generation.
Identity changes take effect on the next full document. The import map,
release script, preloads and styles bind the same immutable release;
old documents and deferred assets retain their original URLs across guard
changes.

Fixed Test can instead set `OD_APP_ARCHIVE_PREFIX=app-releases/test/`
with the existing Test shell asset archive bucket and region, omitting
`OD_APP_STORE`. It uses the same read-only S3 identity and bounded archive
reader. Each App graph lives under `app-releases/test/<app>/<version>/`;
metadata is bounded, hash-checked and cached by immutable version. Files
must be listed in that exact graph. Stage and validate the artifact first,
then conditionally create every file under the scoped prefix with the
approved separate publisher role; create `release.json` last. Existing
keys must match their expected SHA-256 before activation. Verify both
serving gateways can read the immutable graph before the pointer CAS.
Feature flag tables and role identities must not be reused for pointers.

For the fixed Test rehearsal, dispatch **Publish gateway image** on main
with `test_remote_host=true`, `compose_motion=true`,
`register_fixed_test=true`, `register_orbit=false` and
`bootstrap_fixed_test=false`. The Test image has a distinct
`-test-remote` tag and the existing pinned B4 Motion mount plus the remote
host metadata; registration targets the fixed Orbit application shared by Test and Prod.
Default main publication remains B4. Before enabling App delivery in the
fixed Test chart, verify the exact remote digest and archived assets;
coordinate the Test deployment window so a later default main
auto-publication cannot replace the host underneath the rehearsal.
After the rehearsal disable the Test-only registry opt-in before restoring
the ordinary Test publication mode. Never promote or deploy this
`-test-remote` release to Prod in Orbit.
