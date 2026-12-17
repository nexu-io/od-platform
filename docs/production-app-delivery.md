# Production Game and Motion delivery

This is a proposed infrastructure contract. Delivery defaults off. No resources,
deployment values, registrations or traffic changes are provisioned here. Each
production write and rollout requires separate owner and company approval.
The platform team owns this permanent deployment setting.

## Infrastructure review checklist

Use account `186593931982` in `us-east-1`. Confirm each grant before enabling
the reader. Keep Test, staging, previews, Design and pilot signers out of every
trust policy. Use temporary sessions and a separate role for each operation.

- [ ] Reserve `s3://refly-prod-od-gateway-assets-186593931982/app-releases/prod/{game,motion}/<version>/`.
      Each version contains `release.json` and `files/<relative-path>`.
      Require conditional create with `If-None-Match: *`, SHA-256 checksums and
      retention of all versions. Deny overwrite and delete. Keep existing shell
      asset grants separate.
- [ ] Grant the existing `refly-prod-od-gateway-assets-fixed-reader` only
      `s3:GetObject` on these two additional prefixes. Each
      `refly-prod-od-<app>-artifact-publisher` gets conditional `s3:PutObject`
      and `s3:GetObject` on its own prefix. No bucket listing is required.
- [ ] Provision `refly-prod-od-release-pointers` with string partition key
      `pk` and string sort key `sk`. Limit leading keys to `prod#game` and
      `prod#motion`. Each partition has `current` and append-only
      `audit#<16-digit-generation>` items. Enable backups.
- [ ] Grant `refly-prod-od-release-pointers-reader` only `dynamodb:GetItem`.
      The gateway reads current items consistently. Bind the two reader roles
      to the gateway's projected web identity. Grant
      `refly-prod-od-release-pointers-status` only `GetItem` and `Query`.
- [ ] Grant `refly-prod-od-<app>-pointer-publisher` readback on that product's
      S3 prefix and DynamoDB `GetItem`, `Query` and transactional `PutItem`
      on that product's partition. Restrict puts to transactions. The CLI
      atomically checks the current generation and creates a new audit item.
- [ ] Project distinct production Ed25519 public keys as read-only SPKI PEM
      files at `/var/run/od-production/game.pub` and
      `/var/run/od-production/motion.pub` on the gateway and release runner.
      Keep private keys in the approved build signing service. Review the
      repository, product commit and builder provenance before signing.
      Each file accepts one or more complete Ed25519 SPKI PEM blocks. Add the
      new key alongside the old one on all readers and release runners before
      changing signers. Any listed key can verify a signature. Malformed blocks
      or other algorithms invalidate the file. Retain every key needed to serve
      older assets and verify rollback releases.

## Build the host from a reviewed platform commit

In **Publish gateway image**, manually select `main` and set only
`production_host=true`. Turn off `compose_motion` (which defaults on), OGSD,
remote Test, fixed Test registration, Orbit registration and bootstrap.
Mixed modes fail before publication. A push to main never selects this job.

The read-only build packages a clean archive of the dispatched commit.
A separate publisher verifies the archive SHA-256, runtime image ID and main
tip. It pushes only `ghcr.io/nexu-io/od-platform-gateway:prod-host-<sha>-<run>-<attempt>`,
pulls the digest back, checks the shared files and verifies the GitHub build
provenance against `production-gateway.yml` and the exact main commit.
Keep the `production-receipt-<run>-<attempt>` artifact with the approval evidence.
Its `receipt.json` records the image digest, source SHA, host descriptor SHA-256,
fingerprint, shared file hashes and the reviewed Motion pin. The pin is reference
data only. Both products load remotely. This workflow has no cloud archive,
registration or deployment step.

For local verification use a clean archive of the approved full commit on main. This local build
does not push or register an image. The production build creates shared
modules from the locked shell dependencies with no bundled product. It verifies
`.od-motion-host.json` against the actual asset bytes and private symbol receipt.
The ordinary main workflow still requires that file to be absent.

```sh
set -eu
revision=$(git rev-parse --verify "${APPROVED_PLATFORM_SHA}^{commit}")
test "$revision" = "$APPROVED_PLATFORM_SHA"
git merge-base --is-ancestor "$revision" origin/main
out=$(mktemp -d "$TMPDIR/od-host.XXXXXXXX")
git archive "$revision" > "$out/source.tar"
docker buildx build --platform linux/amd64 --target runtime \
  --build-arg OD_PROD_REMOTE_HOST=1 --build-arg "OD_PLATFORM_SOURCE=$revision" \
  --label "org.opencontainers.image.revision=$revision" \
  --metadata-file "$out/build.json" --output "type=docker,dest=$out/image.tar" \
  - < "$out/source.tar"
```

Keep the source revision, build metadata, image digest and host fingerprint
together. Extract `/app/shell` from that exact image for activation. Use the
deployed manifest digest for `OD_RELEASE_DIGEST` and `--x-od-release`.
The CLI and gateway encode it losslessly as `prod-sha256-<hex>` in the schema
2 rollout ID, including in audit entries. Status reports the HTTP digest form.

## Reader configuration

Leave `OD_PROD_APP_DELIVERY` unset or `0` for existing deployments.
Enabling requires all of the following.

| Setting                                            | Required value                                           |
| -------------------------------------------------- | -------------------------------------------------------- |
| `OD_PROD_APP_DELIVERY`, `OD_POINTER_DDB_ENABLED`   | `1` for both                                             |
| `OD_DEPLOYMENT_ENV`                                | `prod`                                                   |
| `OD_RELEASE_DIGEST`                                | `sha256:<64 lowercase hex digits>`                       |
| `OD_ASSET_ARCHIVE_REGION`, `OD_POINTER_DDB_REGION` | `us-east-1`                                              |
| `OD_ASSET_ARCHIVE_BUCKET`                          | `refly-prod-od-gateway-assets-186593931982`              |
| `OD_APP_ARCHIVE_PREFIX`                            | `app-releases/prod/`                                     |
| `OD_POINTER_DDB_TABLE`                             | `refly-prod-od-release-pointers`                         |
| `AWS_ROLE_ARN`, `OD_POINTER_DDB_READ_ROLE_ARN`     | Exact archive and pointer reader ARNs from the checklist |
| `AWS_WEB_IDENTITY_TOKEN_FILE`                      | Absolute projected token path                            |

Supply the reviewed registry with enabled services, `motionDelivery: "import-map"`
for Motion and `appDelivery: ["game"]` for Game. Omit local stores, AWS profiles,
fixture settings, Test partitions, Game pilot signing and traffic drills.

## Product release contract

For each production build, use the schema 1 graph from the product commit.
Include `environment: "prod"` and the image's `hostFingerprint` in the body
before computing `version` as the lowercase SHA-256 of UTF-8
`JSON.stringify(body)`. Sign the exact UTF-8 string
`od-platform:prod:<app>:<version>` without a newline. Store
`{"release":{...body,"version":"..."},"signature":"..."}` in `release.json`
with a standard padded base64 signature. Preserve JSON property order.
The file inventory binds every asset. The gateway checks S3 checksums before
streaming assets. Missing signatures, incompatible graphs and image mismatches
make the affected product unavailable.

Run the following local checks with the projected public keys and signed
artifact directories. Repeat for each app and archive both versions on first use.

```sh
cli=scripts/releases/production-release.ts
node "$cli" archive --environment prod --app "$app" --artifact "$candidate" --dry-run
node "$cli" activate --environment prod --app "$app" --dry-run \
  --previous "$previous" --candidate "$candidate" --expect-generation "$generation" \
  --host "$shell" --registry "$registry" --x-od-release "$image_digest" \
  --actor "$actor" --reason "$reason"
```

Dry runs perform local checks only. The separate read-only command
`node scripts/releases/production-release.ts status --environment prod --app game`
requires the status role and contacts AWS. Use `motion` for the other partition.
Only after approval may a writer replace `--dry-run` with
`--write-production --approval <reference>`. Archive verifies every uploaded
or pre-existing object and writes the descriptor last. Both readback steps
require the stored S3 SHA-256 checksum and the hash of the downloaded bytes
to match the signed inventory. Activation reads back
both complete archives before CAS. Use generation 0 only for an empty partition.
On conflict inspect status and review the new state before retrying.

The previous release becomes both stable and emergency fallback. The candidate
is current for all visitors. For a product-only rollback on the same image,
obtain separate approval and activate the retained previous graph with the
current graph as previous and the latest generation.

## Game host rotation and rollback

For the December 21 launch, include this reader in **both** the launch and
rollback images. Verify both before admitting traffic. Older binaries reject
the transition field and older publishers cannot read its audit history.
Stop if either image or any pointer writer is incompatible. For a confirmed
empty partition, activate a single approved image before exposing the route.
Verify both Ready Pods independently before traffic. Once a Game pointer
exists, use the following process for a host change in either direction.

This procedure covers Game only. Motion still pins one image. If Motion is
live on the same gateways, stop until an independent approved plan protects
Motion throughout the roll. Never apply the Game commands to Motion. Each
production write, rollout, rollback and traffic change needs explicit owner
and company approval for that action.

1. Freeze concurrent changes. Save status, both image receipts, signed
   artifacts and raw per-Pod reads. Require a healthy singleton pointer,
   matching audit and two Ready Pods serving the current image and version.
   Rebind both stable and candidate to the target fingerprint, preserving
   all other body fields and order. Recompute versions, sign and archive
   both as above. Reuse signed graphs if the fingerprint is unchanged.
   Verify both images can serve both sets of immutable assets for open tabs.
2. Use the target image's extracted shell and rebound pair. Run locally
   against a fresh status snapshot for each phase. The write uses the live
   pointer and checks both archives. Keep separate approvals for each CAS.

```bash
set -euo pipefail
cli=scripts/releases/production-release.ts
scope=(--environment prod --app game)
node "$cli" status "${scope[@]}" > "$SNAPSHOT"
target=(--host-only --previous "$TARGET_STABLE" --candidate "$TARGET_CANDIDATE"
  --host "$TARGET_SHELL" --registry "$REGISTRY" --x-od-release "$TARGET_DIGEST"
  --actor "$OPERATOR" --reason "$CHANGE")
prepare=(activate "${scope[@]}" "${target[@]}" --phase prepare --expect-generation "$G")
node "$cli" "${prepare[@]}" --dry-run --snapshot "$SNAPSHOT"
```

3. After approval replace `--dry-run --snapshot "$SNAPSHOT"` with
   `--write-production --approval "$PREPARE_APPROVAL"`. Read status and audit.
   Expect G+1 with the original image and graphs intact, both fingerprints
   and a temporary `gameHost` binding for the target image rollout ID,
   fingerprint, stable and candidate. Two images with identical fingerprints
   share one set member. Each image selects only its bound signed graphs.
   Kill selects the corresponding stable graph on both.
4. Require G+1 on fresh Game documents from both original Pods before
   rolling. Monitor both generations. Require all old Pods drained, two
   Ready target Pods and [direct Game readback](test-app-release.md#game-readback)
   using `prod#game`, the target digest, fingerprint and rebound version.
   Check each descriptor SHA-256 and X-OD-Release against the target receipt.
   Save fresh status and set `PAIR_GENERATION` to the observed G+1.

```bash
node "$cli" status "${scope[@]}" > "$SNAPSHOT"
finish=(activate "${scope[@]}" "${target[@]}" --phase finish
  --expect-generation "$PAIR_GENERATION" --readback "$READBACK")
node "$cli" "${finish[@]}" --dry-run --snapshot "$SNAPSHOT"
```

5. After independent approval replace the dry-run and snapshot arguments
   with `--write-production --approval "$FINISH_APPROVAL"`. Require G+2,
   one fingerprint, the target image and graphs, no temporary binding and
   a matching audit row. Verify both Pods again, including old tab assets.

Stop on any error or conflict. Reread status and audit before retrying.
If preparation never committed, leave the original fleet in place. During
transition retain both bindings, restore the original image if needed and
finish only after repeating the checks with the surviving image, its pair
and fresh readbacks. After cleanup reverse the roles and repeat both phases
to roll back. Never restore an older generation. Keep the change freeze until
the final singleton and both Pods agree.

## Motion host upgrade

Use `activate --host-only` for Motion with the new image digest, extracted
shell and both unchanged product releases in their existing roles. A first
activation or killed rollout cannot use this mode. Rebind, sign and archive
both descriptors as above. Dry-run first. After separate approval the write
checks the old fingerprint, verifies both archives and advances by CAS.
Use the retained pair and latest generation for a separately approved rollback.
Coordinate the switch since a mismatched Motion replica refuses mounts.
