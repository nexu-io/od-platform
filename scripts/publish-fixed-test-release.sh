#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${ORBIT_BUILD_TOKEN:?Configure the fixed Test Orbit build token in the GitHub environment}"
: "${ORBIT_APP_ID:?Configure the fixed platform Orbit application ID}"
[[ "$GITHUB_EVENT_NAME" == push && "$GITHUB_REF" == refs/heads/main ]] || {
  echo "Fixed Test auto-publication requires a main push" >&2; exit 1;
}
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ && "${ARCHIVED_DIGEST:-}" == "$DIGEST" ]] || {
  echo "Fixed Test auto-publication requires the exact archived image digest" >&2; exit 1;
}
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid release source SHA" >&2; exit 1; }

build_id="$GITHUB_REPOSITORY:$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT"
build_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
payload="$RUNNER_TEMP/fixed-test-publication.json"
response="$RUNNER_TEMP/fixed-test-publication-response.json"
jq -n --arg app "$ORBIT_APP_ID" --arg sourceRef "$GITHUB_REF" --arg sourceSha "$GITHUB_SHA" \
  --arg buildId "$build_id" --arg buildUrl "$build_url" \
  --arg uri "ghcr.io/nexu-io/od-platform-gateway@$DIGEST" --arg digest "$DIGEST" \
  '{$app, environment: "test", $sourceRef, $sourceSha, $buildId, $buildUrl, artifact: {kind: "container", $uri, $digest}}' > "$payload"

# /releases only schedules auto-deploy when the configured source repository's
# HEAD matches the artifact source SHA. Here the GitOps and image repos differ.
# The scoped cluster-pull publication contract enforces the target's autoDeploy,
# artifact repository, approval policy, and active-operation lock on the server.
status=$(printf 'header = "Authorization: Bearer %s"\n' "$ORBIT_BUILD_TOKEN" |
  curl --config - --silent --show-error --max-time 30 \
  --header "Idempotency-Key: $build_id:$ORBIT_APP_ID" \
  --header 'Content-Type: application/json' --output "$response" --write-out '%{http_code}' \
  --data-binary "@$payload" "${ORBIT_PUBLICATION_URL:-https://orbit.powerformer.com/api/automation/v1/publications}")
[[ "$status" == 2?? ]] || { echo "Orbit fixed Test publication returned HTTP $status" >&2; exit 1; }

# An accepted receipt can still be pending approval or blocked. Fail closed
# rather than turning a successful release registration into a green deploy job.
if ! receipt=$(jq -ers 'select(length == 1) | .[0] |
  select((.releaseId | type == "string" and test("\\Arel_[A-Za-z0-9_-]+\\z")) and
    (.deploymentId | type == "string" and test("\\Adep_[A-Za-z0-9_-]+\\z")) and
    (.generation | type == "number" and . > 0 and . == floor) and
    (.status == "queued" or .status == "running" or .status == "succeeded") and
    has("blockedReason") and .blockedReason == null) |
  [.releaseId, .deploymentId, .status, .generation] | @tsv' "$response"); then
  echo "Orbit fixed Test did not return an unblocked deployment receipt" >&2
  exit 1
fi
IFS=$'\t' read -r release deployment state generation <<< "$receipt"
printf '### Orbit fixed Test publication\n\nRelease `%s` for `%s`; deployment `%s`, receipt `%s`, generation `%s`.\n\nActual deployment health must be checked in Orbit.\n' \
  "$release" "$DIGEST" "$deployment" "$state" "$generation" | tee -a "$GITHUB_STEP_SUMMARY"
