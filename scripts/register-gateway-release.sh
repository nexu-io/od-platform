#!/usr/bin/env bash
set -euo pipefail

: "${ORBIT_BUILD_TOKEN:?Configure the Orbit build token in the GitHub environment}"
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Invalid gateway image digest" >&2; exit 1; }

source_sha="${ORBIT_RELEASE_SOURCE_SHA:-$GITHUB_SHA}"
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid release source SHA" >&2; exit 1; }

source "$(dirname "$0")/lib/verify-build.sh"
case "${1:-gateway}" in
  gateway) verify_gateway_build gateway-release "$source_sha" ;;
  studio) verify_gateway_build production-gateway "$source_sha" ;;
  staging) verify_gateway_build publish-staging-release "$source_sha" ;;
  bootstrap) verify_bootstrap "$source_sha" ;;
  *) echo "Unknown gateway workflow" >&2; exit 1 ;;
esac || { echo "Gateway provenance verification failed" >&2; exit 1; }

if [[ -z "${SYMBOL_RECEIPT:-}" ]]; then
  symbol_audit="Symbol upload audit: shell@$DIGEST: missing-receipt"
else
  symbol_audit=$(node "$(dirname "$0")/check-symbol-receipt.ts" "$DIGEST" "$source_sha" \
    "$SYMBOL_RECEIPT" "${SYMBOL_MANIFEST_SHA256:-}" "${MOTION_SOURCE:-}") || {
    symbol_audit="Symbol upload warning: shell@$DIGEST: receipt-check-failed"
  }
fi
if [[ "$symbol_audit" != *": uploaded" ]]; then
  printf '::warning::%s\n' "$symbol_audit"
fi
printf '%s\n' "$symbol_audit" | tee -a "$GITHUB_STEP_SUMMARY"

build_id="${ORBIT_RELEASE_BUILD_ID:-$GITHUB_REPOSITORY:$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT}"
build_url="${ORBIT_RELEASE_BUILD_URL:-$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID}"
idempotency_key="$build_id${ORBIT_IDEMPOTENCY_SCOPE:+:$ORBIT_IDEMPOTENCY_SCOPE}"
payload="$RUNNER_TEMP/release.json"
response="$RUNNER_TEMP/release-response.json"
jq -n --arg appId "$ORBIT_APP_ID" --arg sourceRef "$GITHUB_REF" --arg sourceSha "$source_sha" \
  --arg buildId "$build_id" --arg buildUrl "$build_url" \
  --arg uri "ghcr.io/nexu-io/od-platform-gateway@$DIGEST" --arg digest "$DIGEST" \
  '{$appId, $sourceRef, $sourceSha, $buildId, $buildUrl, artifact: {kind: "container", $uri, $digest}}' > "$payload"
status=$(printf 'header = "Authorization: Bearer %s"\n' "$ORBIT_BUILD_TOKEN" |
  curl --config - --silent --show-error --max-time 30 --retry 5 --retry-delay 20 --retry-max-time 150 \
  --retry-connrefused --header "Idempotency-Key: $idempotency_key" \
  --header 'Content-Type: application/json' --output "$response" --write-out '%{http_code}' \
  --data-binary "@$payload" "${ORBIT_RELEASE_URL:-https://orbit.powerformer.com/api/automation/v1/releases}")
[[ "$status" == 2?? ]] || { echo "Orbit release registration returned HTTP $status" >&2; exit 1; }
release=$(jq -ers 'select(length == 1) | .[0].id | strings | select(test("\\Arel_[A-Za-z0-9_-]+\\z"))' "$response")
printf "### Orbit release\n\n\`%s\` for \`%s\`.\n" "$release" "$DIGEST" >> "$GITHUB_STEP_SUMMARY"
