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

Before signing a new Game build, verify that its reviewed source SHA matches
the current tip of `main` in `nexu-io/opengame`. Record that SHA with the build
provenance. Archive and activation verify signed artifacts without querying
the live branch, so retained releases remain available for rollback.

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
is current for all visitors. For a host change, rebind and sign the previous
graph for the new host without changing its product content. Coordinate image
and pointer changes in an approved window since mismatched replicas refuse
mounts. To revert, obtain separate approval and activate the retained previous
graph with the current graph as previous and the new expected generation.

## Upgrade the host without changing either product

Use `activate --host-only` separately for each product. Keep the two distinct
product releases in their existing roles. The normal activation path promotes
the active graph to stable, which is inappropriate for this operation.

1. Record the current generation, image, stable and candidate versions. A
   first activation or a killed rollout cannot use this mode.
2. Rebind both signed descriptors to the new shell's fingerprint. Preserve
   every other body field and its order, recalculate both versions, have
   the approved signer sign them, and archive both new graphs. If the
   fingerprint stays the same, reuse the existing signed graphs.
3. Pass the rebound stable directory as `--previous` and the rebound current
   directory as `--candidate`. Use the new image digest and extracted shell.
   For a local rehearsal run the activation command above with `--host-only`
   and `--dry-run`.
4. After separate approval, the write path checks both versions against the
   old fingerprint, rejects product changes or an unchanged image, verifies
   both archives and advances by CAS. Stable remains the emergency fallback.
   To restore the old host, use the same procedure with its retained pair and
   the latest generation after separate approval.
