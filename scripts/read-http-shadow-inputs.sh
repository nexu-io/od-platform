#!/usr/bin/env bash
set -euo pipefail

base=$1
head=$2
event=$3
dir=$4
if ! [[ "$base" =~ ^[a-f0-9]{40}$ && "$head" =~ ^[a-f0-9]{40}$ ]]; then
  echo "Expected exact base and head Git commits" >&2
  exit 1
fi
case "$event" in
  pull_request)
    test "$(git rev-parse HEAD^1)" = "$base"
    test "$(git rev-parse HEAD^2)" = "$head"
    ;;
  push)
    test "$(git rev-parse HEAD)" = "$head"
    if git cat-file -e "$base^{commit}" 2>/dev/null; then
      git merge-base --is-ancestor "$base" "$head"
    fi
    ;;
  *) echo "Unsupported shadow event" >&2; exit 1 ;;
esac

mkdir -p "$dir"
test ! -e "$dir/base.json"
test ! -e "$dir/head.json"
spec=scripts/fixtures/http-contract/openapi.v1.json
for side in base head; do
  if [[ "$side" == base ]]; then revision=$base; else revision=$head; fi
  if git cat-file -e "$revision:$spec" 2>/dev/null; then
    mode=$(git ls-tree "$revision" -- "$spec" | cut -d ' ' -f 1)
    if [[ "$mode" != 100644 && "$mode" != 100755 ]]; then
      echo "Expected a regular Git snapshot at $revision:$spec" >&2
      exit 1
    fi
    git show "$revision:$spec" > "$dir/$side.json"
  fi
done
