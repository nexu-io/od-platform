#!/usr/bin/env bash
set -euo pipefail

revisions=$(gh api --paginate --method GET \
  "repos/$GITHUB_REPOSITORY/actions/workflows/publish-gateway-image.yml/runs" \
  -f branch=main -f event=push -f status=success -F per_page=100 \
  --jq '.workflow_runs[].head_sha')
revisions=$(printf '%s\n' "$revisions" | awk -v head="$GITHUB_SHA" '$0 != head && !seen[$0]++ && ++count <= 3')

container=
trap 'if [[ -n "$container" ]]; then docker rm "$container" >/dev/null; fi' EXIT
mkdir -p .compose/asset-history
while read -r revision; do
  if [[ -z "$revision" ]]; then continue; fi
  case "$revision" in
    sha256:*)
      [[ "$revision" =~ ^sha256:[0-9a-f]{64}$ ]]
      source="$IMAGE@$revision"
      ;;
    *)
      [[ "$revision" =~ ^[0-9a-f]{40}$ ]]
      source="$IMAGE:sha-$revision"
      ;;
  esac
  target=".compose/asset-history/${revision#sha256:}"
  if [[ -d "$target" ]]; then continue; fi
  mkdir "$target"
  docker pull --platform linux/amd64 "$source"
  container=$(docker create --platform linux/amd64 "$source")
  docker cp "$container:/app/shell/assets/." "$target"
  docker rm "$container" >/dev/null
  container=
done <<< "$(printf '%s\n%s\n' "$revisions" "${OD_GATEWAY_ASSET_SEEDS:-}")"
