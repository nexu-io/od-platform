#!/usr/bin/env bash
set -euo pipefail

id=$1
digest=${2#sha256:}
name=$3
zip=$4
[[ "$id" =~ ^[1-9][0-9]*$ && "$digest" =~ ^[a-f0-9]{64}$ ]]
path="repos/$GITHUB_REPOSITORY/actions/artifacts/$id"
gh api "$path" | jq -e --argjson id "$id" --arg digest "sha256:$digest" --arg name "$name" \
  --argjson run "$GITHUB_RUN_ID" --arg sha "$GITHUB_SHA" --argjson repo "$GITHUB_REPOSITORY_ID" '
    .id == $id and .name == $name and .digest == $digest and .expired == false and
    .workflow_run.id == $run and .workflow_run.head_sha == $sha and
    .workflow_run.repository_id == $repo and .workflow_run.head_repository_id == $repo'
gh api "$path/zip" > "$zip"
printf '%s  %s\n' "$digest" "$zip" | sha256sum --check --strict -
