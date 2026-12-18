#!/usr/bin/env bash
set -euo pipefail
[[ "$APP" == motion || "$APP" == game ]]
[[ "$SOURCE" =~ ^[0-9a-f]{40}$ ]]
policy=registry/test-app-builds.json
repo=$(jq -er --arg app "$APP" '.[$app].repository' "$policy")
case "$GITHUB_REF" in
  refs/heads/main)
    branch=$(jq -er --arg app "$APP" '.[$app].branch' "$policy")
    ;;
  refs/heads/feat/site-merge-1222)
    branch=$(jq -er --arg app "$APP" '.[$app].smBranch' "$policy")
    ;;
  *) exit 1 ;;
esac
ref="refs/heads/$branch"
tip=$(git ls-remote --exit-code "https://github.com/$repo.git" "$ref" |
  awk -F '\t' -v ref="$ref" '
    $2 == ref { if (NF != 2) exit 1; count++; sha = $1 }
    END { if (count != 1) exit 1; print sha }
  ')
[[ "$SOURCE" == "$tip" ]]
echo "repo=$repo" >> "$GITHUB_OUTPUT"
