#!/usr/bin/env bash
set -euo pipefail

if [[ "$GITHUB_EVENT_NAME" != push ]]; then
  echo "current=true" >> "$GITHUB_OUTPUT"
  exit 0
fi
[[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]] || {
  echo "Expected an exact main push SHA" >&2; exit 1;
}
head=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" \
  --jq 'select(type == "object" and .ref == "refs/heads/main" and .object.type == "commit") | .object.sha')
[[ "$head" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid main head SHA" >&2; exit 1; }
if [[ "$GITHUB_SHA" != "$head" ]]; then
  relation=$(gh api "repos/$GITHUB_REPOSITORY/compare/$GITHUB_SHA...$head?per_page=1" --jq '.status')
  [[ "$relation" == ahead ]] || { echo "Main head does not supersede the publication SHA" >&2; exit 1; }
  printf 'Main publication skipped: %s superseded by %s\n' "$GITHUB_SHA" "$head" | tee -a "$GITHUB_STEP_SUMMARY"
  echo "current=false" >> "$GITHUB_OUTPUT"
else
  echo "current=true" >> "$GITHUB_OUTPUT"
fi
