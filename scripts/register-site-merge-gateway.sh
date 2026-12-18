#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${ORBIT_BUILD_TOKEN:?Configure the dedicated Test application build token}"
[[ "$GITHUB_REF" == refs/heads/main &&
   "$GITHUB_WORKFLOW_REF" == nexu-io/od-platform/.github/workflows/site-merge-gateway.yml@refs/heads/main ]] ||
  { echo "Expected main workflow" >&2; exit 1; }

source "$(dirname "$0")/lib/site-merge-gateway.sh"
source "$(dirname "$0")/lib/verify-attestation.sh"
receipt="$RUNNER_TEMP/test-only.json"
uri="ghcr.io/nexu-io/od-platform-gateway@$DIGEST"
if ! site_merge_receipt "$ORBIT_RELEASE_SOURCE_REF" "$ORBIT_RELEASE_SOURCE_SHA" "$DIGEST" "$ORBIT_APP_ID" > "$receipt" ||
   ! verify_attestation "$receipt" site-merge-gateway "$GITHUB_SHA" ||
   ! verify_attestation "oci://$uri" site-merge-gateway "$GITHUB_SHA"; then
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
