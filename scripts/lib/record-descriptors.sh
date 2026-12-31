#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/verify-build.sh"
verify_main_build "$1" "$2"
test "$GITHUB_EVENT_NAME" = "$2"
shift 2
index=0
for file in "$@"; do
  digest=$(sha256sum "$file")
  target="$RUNNER_TEMP/release-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-${digest%% *}.json"
  cp "$file" "$target"
  cmp "$file" "$target"
  echo "descriptor$((++index))=$target" >> "$GITHUB_OUTPUT"
done
