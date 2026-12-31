#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/verify-build.sh"
workflow=$1 sha=$2 run=$3 attempt=$4 digest=$5
event=workflow_dispatch
if [[ "$workflow" == ci ]]; then event=push; fi
verify_build_run "$workflow" "$event" "$sha" "$run" "$attempt" >/dev/null
artifact=$(build_artifact "$run" "$sha" "release-$run-$attempt-$digest.json")
test "${artifact#*$'\t'}" = "sha256:$digest"
