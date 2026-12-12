#!/usr/bin/env bash
# Positive allowlist. Missing history, renamed code, unknown paths and empty diffs run all scenarios.
set -euo pipefail
case "$GITHUB_EVENT_NAME" in
  pull_request) field=.pull_request.base.sha ;;
  merge_group) field=.merge_group.base_sha ;;
  push) field=.before ;;
  *) field=null ;;
esac
base=$(jq -r "$field // empty" "$GITHUB_EVENT_PATH" 2>/dev/null || true)
scope=full
paths=$(mktemp)
trap 'rm -f "$paths"' EXIT
if [[ "$base" =~ ^[0-9a-f]{40}$ && "$base" != "$GITHUB_SHA" ]] &&
   [[ $(git rev-parse --is-shallow-repository) == false && $(git rev-parse HEAD) == "$GITHUB_SHA" ]] &&
   git merge-base --is-ancestor "$base" HEAD 2>/dev/null &&
   git diff --no-renames --name-only -z "$base" HEAD > "$paths" && [[ -s "$paths" ]]; then
  scope=minimal
  while IFS= read -r -d '' path; do
    case "$path" in
      docs/*.md|README.md) ;;
      *) scope=full; break ;;
    esac
  done < "$paths"
fi
echo "scope=$scope" >> "$GITHUB_OUTPUT"
printf 'Offline compatibility scope — %s at %s, event %s.\n' "$scope" "$GITHUB_SHA" "$GITHUB_EVENT_NAME" >> "$GITHUB_STEP_SUMMARY"
