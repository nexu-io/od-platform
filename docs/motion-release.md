# Independent Motion releases

B4 is the default for every registry. An environment can opt in with
`"motionDelivery": "import-map"` and an enabled Motion product. Build the shell with
`--mode remote` for this environment. It includes the pinned B4 mount as a rollback target
and exports the same React, renderer, Router, contracts, and SDK modules the shell uses.

## Build and stage

Use the same Motion package tarball accepted by B4 and identify the Motion source commit.
The `remote` mode builds both the shell and the independent release. Use `artifact` mode
for subsequent Motion releases. It builds the independent artifact without rebuilding
the shell. Both modes also accept `--motion-dir` with a built Motion package.

```sh
pnpm compose:motion --tarball "$MOTION_TARBALL" --mode remote \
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

```sh
version=$(node scripts/releases/motion-release.ts install --store "$OD_MOTION_STORE" \
  --artifact .compose/motion-release)
node scripts/releases/motion-release.ts activate --store "$OD_MOTION_STORE" \
  --registry "$OD_REGISTRY_PATH" --host .compose/remote-shell \
  --expect b4 --to "$version" --actor "$OPERATOR" --reason "$CHANGE_REFERENCE"
```

Pass one `--host` for each serving remote-capable shell build during a rollout.
The CLI checks the mount and capability offer for the environment, declared dependency
ranges against each host, and the installed file hashes before moving the pointer.
If the
current value differs from `--expect`, reread it using the `status` command and confirm
the intended change. Use `activate` with the retained release ID for a rollback to that
release or `--to b4` to select the packaged Motion. The pointer and its audit history
are updated in one rename. A process interrupted while holding the write lock can
leave `.pointer-lock`. Confirm no writer is active before removing the directory.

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
  --store "$OD_MOTION_STORE" --registry "$OD_REGISTRY_PATH" \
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
module. The gateway emits startup hints for the requested route. Direct Explore pages also
hint up to three mapped shared modules used by the release. The independent artifact groups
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
