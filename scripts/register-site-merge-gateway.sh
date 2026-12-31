#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${ORBIT_BUILD_TOKEN:?Configure the dedicated Test application build token}"
source "$(dirname "$0")/lib/site-merge-gateway.sh"
source "$(dirname "$0")/lib/verify-build.sh"
receipt="$RUNNER_TEMP/test-only.json"
uri="ghcr.io/nexu-io/od-platform-gateway@$DIGEST"
if ! site_merge_receipt "$ORBIT_RELEASE_SOURCE_REF" "$ORBIT_RELEASE_SOURCE_SHA" "$DIGEST" "$ORBIT_APP_ID" > "$receipt" ||
   ! verify_main_build site-merge-gateway workflow_dispatch ||
   ! checksum=$(sha256sum "$receipt") ||
   [[ "$BUILD_RECEIPT" != "$GITHUB_SHA:$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT:${checksum%% *}" ]] ||
   ! verify_registry_digest "ghcr.io/nexu-io/od-platform-gateway:$(jq -er .tag "$receipt")" "$DIGEST"; then
  echo "Invalid Test-only receipt, target or image provenance" >&2
  exit 1
fi

build="$GITHUB_REPOSITORY:$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT:test-only"
payload="$RUNNER_TEMP/test-only-release.json"
response="$RUNNER_TEMP/test-only-response.json"
jq --arg buildId "$build" --arg uri "$uri" \
  --arg buildUrl "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" \
  '{appId, sourceRef, sourceSha, $buildId, $buildUrl, artifact: {kind: "container", $uri, digest: .digest}}' \
  "$receipt" > "$payload"
status=$(printf 'Authorization: Bearer %s\n' "$ORBIT_BUILD_TOKEN" |
  curl --silent --show-error --header @- --header "Idempotency-Key: $build" \
    --max-time 30 --retry 5 --retry-delay 20 --retry-max-time 150 --retry-connrefused \
    --json "@$payload" --output "$response" --write-out '%{http_code}' \
    "${ORBIT_RELEASE_URL:-https://orbit.powerformer.com/api/automation/v1/releases}")
[[ "$status" == 2?? ]] || { echo "Test registration returned HTTP $status" >&2; exit 1; }
release=$(jq -ers 'select(length == 1) | .[0].id | strings | select(test("\\Arel_[A-Za-z0-9_-]+\\z"))' "$response")
printf 'Test-only Orbit release %s for %s at %s\n' "$release" "$ORBIT_APP_ID" "$DIGEST" >> "$GITHUB_STEP_SUMMARY"
