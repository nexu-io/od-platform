#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Production host verification failed at line $LINENO" >&2' ERR

: "${SOURCE:?Expected production host source SHA}"
repo=nexu-io/od-platform
image=ghcr.io/$repo-gateway
api=repos/$repo
[[ "$SOURCE" =~ ^[0-9a-f]{40}$ && "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "$BUILD_RUN" =~ ^[1-9][0-9]{0,14}$ && "$BUILD_ATTEMPT" =~ ^[1-9][0-9]{0,8}$ ]]
[[ "$BUILD_RUN" != "$GITHUB_RUN_ID" ]]
case "$DESTINATION" in
  app_3c25fc36b31149c5a31a993e0ab9ba64|app_134d01e0a32c4d94b14ee2371d3410e1) ;;
  *) echo "Unknown gateway destination" >&2; exit 1 ;;
esac

git merge-base --is-ancestor "$SOURCE" "$GITHUB_SHA"
bash scripts/releases/verify-main-approval.sh "$SOURCE"

source scripts/lib/verify-build.sh
run="$api/actions/runs/$BUILD_RUN"
attempt="$run/attempts/$BUILD_ATTEMPT"
verify_build_run publish-gateway-image workflow_dispatch "$SOURCE" "$BUILD_RUN" "$BUILD_ATTEMPT" |
  jq -e --arg sha "$SOURCE" '.workflow_id == 443137702 and
  any(.referenced_workflows[]; .sha == $sha and .ref == "refs/heads/main" and
    .path == ("nexu-io/od-platform/.github/workflows/production-gateway.yml@" + $sha))' >/dev/null
gh api "$attempt/jobs?per_page=100" | jq -e --arg sha "$SOURCE" --argjson run "$BUILD_RUN" --argjson k "$BUILD_ATTEMPT" '
  .total_count == (.jobs | length) and
  ([.jobs[] | select(.run_id == $run and .run_attempt == $k and .head_sha == $sha and
    .status == "completed" and .conclusion == "success") | .name] | sort) ==
    ["production / build", "production / publish"]' >/dev/null

tag="$image:prod-host-$SOURCE-$BUILD_RUN-$BUILD_ATTEMPT"
name="production-receipt-$BUILD_RUN-$BUILD_ATTEMPT"
artifact=$(build_artifact "$BUILD_RUN" "$SOURCE" "$name")
IFS=$'\t' read -r id checksum <<< "$artifact"
work=$(mktemp -d "$RUNNER_TEMP/verified-host.XXXXXXXX")
gh api "$api/actions/artifacts/$id/zip" > "$work/receipt.zip"
test "sha256:$(sha256sum "$work/receipt.zip" | cut -d' ' -f1)" = "$checksum"
test "$(unzip -Z1 "$work/receipt.zip")" = receipt.json
unzip -p "$work/receipt.zip" receipt.json > "$work/receipt.json"

verify_registry_digest "$tag" "$DIGEST"
docker pull "$image@$DIGEST"
container=$(docker create "$image@$DIGEST")
trap 'docker rm "$container" >/dev/null' EXIT
docker cp "$container:/app/shell" "$work/shell"
docker cp "$container:/app/release-manifest.json" "$work/inventory.json"
jq -e '.schema == 1 and .products == {}' "$work/inventory.json" >/dev/null
mkdir "$work/compose"
git show "$SOURCE:compose/motion-pin.json" > "$work/compose/motion-pin.json"
script=$PWD/scripts/releases/production-host-receipt.sh
(cd "$work" && bash "$script" shell "$tag" "$DIGEST" "$SOURCE") > "$work/computed.json"
jq -es 'length == 2 and .[0] == .[1]' "$work/receipt.json" "$work/computed.json" >/dev/null
printf 'Verified %s at %s with artifact %s (%s)\n' "$tag" "$DIGEST" "$id" "$checksum" >> "$GITHUB_STEP_SUMMARY"
printf 'digest=%s\n' "$DIGEST" >> "$GITHUB_OUTPUT"
