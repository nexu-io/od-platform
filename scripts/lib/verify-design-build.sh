#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/verify-build.sh"
verify_main_build publish-design-test workflow_dispatch
cd "$RUNNER_TEMP/design-artifacts"
[[ "${EXPECTED:?}" =~ ^[0-9a-f]{64}$ ]]
test "$(sha256sum build.json | cut -d' ' -f1)" = "$EXPECTED"
jq -e --arg source "$OD_SOURCE" --arg platform "$GITHUB_SHA" --arg fallback "$OD_FALLBACK" \
  --arg run "$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT" --arg checksums "$(sha256sum checksums.txt | cut -d' ' -f1)" \
  '.source==$source and .platform==$platform and .fallback==$fallback and .run==$run and .checksums==$checksums' build.json >/dev/null
diff <(awk '{print $2}' checksums.txt) <(printf '%s\n' image.tar candidate/release.json fallback/release.json)
sha256sum --check --strict checksums.txt
