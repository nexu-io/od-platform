#!/usr/bin/env bash
set -euo pipefail

history=.compose/asset-history
container=
staging=
cleanup() {
  if [[ -n "$container" ]]; then docker rm "$container" >/dev/null; fi
  if [[ -n "$staging" ]]; then rm -rf "$staging"; fi
}
trap cleanup EXIT
mkdir -p "$history"

resolve_digest() {
  docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}'
}

release_digest() {
  local run=$1 attempt=$2 revision=$3 event=$4 source result
  while (( attempt > 0 )); do
    source="$IMAGE:run-$run-$attempt"
    if result=$(resolve_digest "$source" 2>&1); then
      printf '%s\n' "$result"
      return
    fi
    if [[ "$result" != "ERROR: $source: not found" ]]; then
      printf '%s\n' "$result" >&2
      return 1
    fi
    attempt=$((attempt - 1))
  done
  if [[ "$event" == push ]]; then resolve_digest "$IMAGE:sha-$revision"; fi
}

copy_assets() {
  local digest=$1 target
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
  target="$history/${digest#sha256:}"
  if [[ -d "$target" ]]; then return; fi
  staging=$(mktemp -d "$history/.extract.XXXXXX")
  docker pull --platform linux/amd64 "$IMAGE@$digest"
  container=$(docker create --platform linux/amd64 "$IMAGE@$digest")
  docker cp "$container:/app/shell/assets/." "$staging"
  docker rm "$container" >/dev/null
  container=
  mv "$staging" "$target"
  staging=
}

if [[ -n "${OD_GATEWAY_GRA_PREDECESSOR:-}" ]]; then
  copy_assets "$OD_GATEWAY_GRA_PREDECESSOR"
fi

while read -r recovery; do
  if [[ -n "$recovery" ]]; then copy_assets "$recovery"; fi
done <<< "${OD_GATEWAY_GRA_RECOVERY:-}"

runs=$(gh api --paginate --method GET \
  "repos/$GITHUB_REPOSITORY/actions/workflows/publish-gateway-image.yml/runs" \
  -f branch=main -f status=success -F per_page=100 \
  --jq '.workflow_runs[] | select(.event == "push" or .event == "workflow_dispatch") |
    [.updated_at, .id, .run_attempt, .head_sha, .event] | @tsv' | LC_ALL=C sort -r)

retained_pushes=0
retained_dispatches=0
push_digests=" "
dispatch_digests=" "
while read -r _ run attempt revision event; do
  if [[ -z "$run" || "$run" == "$GITHUB_RUN_ID" ]]; then continue; fi
  if [[ "$event" == workflow_dispatch ]] && (( retained_dispatches == 3 )); then continue; fi
  [[ "$run" =~ ^[0-9]+$ && "$attempt" =~ ^[1-9][0-9]*$ && "$revision" =~ ^[0-9a-f]{40}$ ]]
  digest=$(release_digest "$run" "$attempt" "$revision" "$event")
  if [[ -z "$digest" ]]; then continue; fi
  if [[ "$event" == push ]]; then
    if [[ "$push_digests" == *" $digest "* ]]; then continue; fi
    push_digests+="$digest "
    retained_pushes=$((retained_pushes + 1))
  else
    if [[ "$dispatch_digests" == *" $digest "* ]]; then continue; fi
    dispatch_digests+="$digest "
    retained_dispatches=$((retained_dispatches + 1))
  fi
  copy_assets "$digest"
  if (( retained_pushes == 3 )); then break; fi
done <<< "$runs"

while read -r seed; do
  if [[ -z "$seed" ]]; then continue; fi
  if [[ "$seed" =~ ^[0-9a-f]{40}$ ]]; then seed=$(resolve_digest "$IMAGE:sha-$seed"); fi
  copy_assets "$seed"
done <<< "${OD_GATEWAY_ASSET_SEEDS:-}"
