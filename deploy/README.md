# deploy

## Run the shell and Motion locally

With Docker Engine and Docker Compose v2, run this from the repository root.

```sh
docker compose -f deploy/compose.yaml up -d
```

Open <http://127.0.0.1:8787>. The shell opens Motion Explore. Open a built-in
template to enter the editor. Motion uses dev authentication and the mock model
gateway. The gateway and RustFS endpoint for browser uploads and downloads
bind to loopback. Use `OD_STACK_PORT` (default `8787`) or `OD_STACK_S3_PORT`
(default `9000`) if a port is occupied, then open the updated gateway URL.

The shipped gateway and Motion images run on Linux AMD64. ARM64 hosts need
AMD64 emulation. Allocate at least 8 GiB to the Docker VM for 1080p exports.

```sh
docker compose -f deploy/compose.yaml down
```

Add `-v` to delete the local database, queue, and object storage volumes.

### Image versions and registry

[`compose.yaml`](compose.yaml) pins every image by digest. Its defaults pair the
Motion-enabled gateway from od-platform commit
`6d6d192776d6ecb6f7c623f2e3863f076c7dbd96` with the OpenMotion service images
from `f1f9c3e79289ce0c83101e0c10231e5e69ce23c5`. The default database, queue,
and object store are PostgreSQL 17 Bookworm, Redis 7 Alpine, and RustFS 1.0.6.
For a different release, set `OD_GATEWAY_IMAGE` and the `OPENMOTION_*_IMAGE`
variables to compatible digest-qualified references. Set
`OD_STACK_IMAGE_PLATFORM` if that release targets another architecture.
[`registry.local.json`](registry.local.json) routes Motion requests from the
gateway to the API on the Compose network.

The Motion service definitions follow OpenMotion's
[`deploy/docker-compose.yml`](https://github.com/nexu-io/openmotion/blob/f1f9c3e79289ce0c83101e0c10231e5e69ce23c5/deploy/docker-compose.yml).
Compose `include` would import the upstream services with their source builds and
host port mappings, and `extends` would require an upstream checkout and overrides
for those fields. This file adapts those definitions to run from published digests,
sets the gateway as Motion's public origin, and seeds the catalog from bundled
templates. Review the upstream Compose file when updating the Motion image digests.

## Gateway image

Build the default image from the repository root.

```sh
docker build --tag od-platform-gateway:empty .
```

For a Motion image, build `packages/motion` in OpenMotion and pack it with `npm pack`.
Place the tarball at `.compose/motion.tgz` in the Docker build context.

```sh
mkdir -p .compose
cp /path/to/opendesignai-motion.tgz .compose/motion.tgz
docker build --build-arg OD_MOTION_TARBALL=.compose/motion.tgz \
  --tag od-platform-gateway:motion .
```

The Motion image ships with `compose/registry.motion.json` as its default registry.
Mount an environment-specific file at `/app/registry/products.json` with
`products[].serviceUrl` set to the Motion service reachable from the gateway.
To serve a local composed build directly from the gateway, run this from the
repository root and open `http://localhost:8787/motion/explore`.

```sh
OD_SHELL_DIR="$PWD/.compose/dist" OD_REGISTRY_PATH="$PWD/compose/registry.motion.json" \
  node apps/gateway/src/main.ts
```

### Shell assets across releases

Composed publications carry the hashed `/assets/` files from the last three successful
composed main push publications in GHCR and up to three successful composed manual
publications since the oldest of those pushes. Main publication runs queue through image
smoke and registration. Each build attempt gets a separate tag for resolving its digest.
When bootstrapping history from earlier main pushes, the build resolves their full SHA
tags. The build copies only the source image's current assets and deduplicates them by
filename and contents. Missing assets return `404` with `Cache-Control: no-store`.

If a lane still serves a release outside that window, list its gateway digest
(`sha256:…`) or full commit SHA in the `OD_GATEWAY_ASSET_SEEDS` Actions repository
variable, one per line, before building the replacement image. Rollbacks to an
earlier image also restore its own retention set. Tabs loaded from a newer release
can fail to load its chunks after rollback. Check asset coverage against the
active image before a cutover or rollback.

### gr-a gateway asset archive

At rollout, set the `OD_ASSET_ARCHIVE_MODE` Actions repository variable to
`required`. The main publication then uses the gr-a defaults below. The
corresponding Actions variables can override those values.

| Setting                           | gr-a value                                                              |
| --------------------------------- | ----------------------------------------------------------------------- |
| `OD_ASSET_ARCHIVE_BUCKET`         | `refly-test-od-gateway-assets-186593931982`                             |
| `OD_ASSET_ARCHIVE_REGION`         | `us-east-1`                                                             |
| `OD_ASSET_ARCHIVE_WRITE_ROLE_ARN` | `arn:aws:iam::186593931982:role/refly-test-od-gateway-assets-publisher` |

Verify that a main publication has archived the candidate image's assets
before rolling out the gateway. In Orbit, use the reviewed chart revision and
the `gateway.assetArchive` values from the gr-a overlay. That binds the
`od-gra-gateway` ServiceAccount in `orbit-od-gra-7814669a` to the reader role
`arn:aws:iam::186593931982:role/refly-test-od-gateway-assets-reader` and exposes
the bucket, region, and pinned release digest to the gateway. Recheck the exact
namespace before rollout if the lane has been recreated.
[gr-a chart changes](https://code.powerformer.net/infra/apps/pulls/1666)

### gr-a gateway registration

Use the Orbit observation to pin the currently deployed gateway, even when that image
falls outside the publication window. Resolve the healthy digest and pass it to the
manual publication on main.

```sh
predecessor=$(bash scripts/check-gra-gateway-assets.sh "$GRA_LANE_ID" "$GRA_GATEWAY_APP_ID") &&
  gh workflow run publish-gateway-image.yml --ref main \
    -f gra_predecessor_digest="$predecessor"
```

The workflow registers a gr-a release only when the build includes the required
predecessor. It records that digest on the candidate image. Use
`gra_recovery_digests` for any earlier deployments whose assets also need recovery.
Supply full digests, one per line.

After smoke and registration, compare the candidate against the current Orbit
observation before syncing its exact release ID. If the preflight fails, rebuild
against the newly observed digest. Run gr-a gateway syncs sequentially and perform
the check after the prior sync is healthy.

```sh
bash scripts/check-gra-gateway-assets.sh "$GRA_LANE_ID" "$GRA_GATEWAY_APP_ID" "$CANDIDATE_DIGEST"
```
