#!/usr/bin/env bash
set -euo pipefail

base=$1
head=$2
event=$3
dir=$4
[[ "$base" =~ ^[a-f0-9]{40}$ && "$head" =~ ^[a-f0-9]{40}$ ]]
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
    test "$(git cat-file -t "$revision:$spec")" = blob
    git show "$revision:$spec" > "$dir/$side.json"
  fi
done
