#!/usr/bin/env bash
set -euo pipefail
umask 077
evidence="$RUNNER_TEMP/fixed-test-publication-evidence.json"
rm -f "$evidence"

: "${ORBIT_BUILD_TOKEN:?Configure the fixed Test Orbit build token in the GitHub environment}"
: "${ORBIT_APP_ID:?Configure the fixed platform Orbit application ID}"
[[ "$GITHUB_EVENT_NAME" == push && "$GITHUB_REF" == refs/heads/main ]] || {
  echo "Fixed Test auto-publication requires a main push" >&2; exit 1;
}
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ && "${ARCHIVED_DIGEST:-}" == "$DIGEST" ]] || {
  echo "Fixed Test auto-publication requires the exact archived image digest" >&2; exit 1;
}
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid release source SHA" >&2; exit 1; }

source "$(dirname "$0")/lib/verify-attestation.sh"
verify_attestation "oci://ghcr.io/nexu-io/od-platform-gateway@$DIGEST" gateway-release "$GITHUB_SHA" || { echo "Gateway provenance verification failed" >&2; exit 1; }

build_id="$GITHUB_REPOSITORY:$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT"
build_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
payload="$RUNNER_TEMP/fixed-test-publication.json"
response="$RUNNER_TEMP/fixed-test-publication-response.json"
jq -n --arg app "$ORBIT_APP_ID" --arg sourceRef "$GITHUB_REF" --arg sourceSha "$GITHUB_SHA" \
  --arg buildId "$build_id" --arg buildUrl "$build_url" \
  --arg uri "ghcr.io/nexu-io/od-platform-gateway@$DIGEST" --arg digest "$DIGEST" \
  '{$app, environment: "test", $sourceRef, $sourceSha, $buildId, $buildUrl, artifact: {kind: "container", $uri, $digest}}' > "$payload"

# GitOps and artifact source repositories differ, so release-only HEAD matching cannot schedule deployment.
status=$(printf 'header = "Authorization: Bearer %s"\n' "$ORBIT_BUILD_TOKEN" |
  curl --config - --silent --show-error --max-time 30 \
  --header "Idempotency-Key: $build_id:$ORBIT_APP_ID" \
  --header 'Content-Type: application/json' --output "$response" --write-out '%{http_code}' \
  --data-binary "@$payload" "${ORBIT_PUBLICATION_URL:-https://orbit.powerformer.com/api/automation/v1/publications}")
if [[ "$status" == 409 ]]; then
  if reason=$(python3 -I - "$response" <<'PY'
import json
import sys
import uuid

def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj

def reject_constant(value):
    raise ValueError

try:
    with open(sys.argv[1], encoding="utf-8") as response:
        error = json.load(response, object_pairs_hook=unique_object, parse_constant=reject_constant)
    if not isinstance(error, dict) or error.keys() != {"code", "message", "traceId"}:
        sys.exit(1)
    if not all(isinstance(value, str) and value.strip() for value in error.values()):
        sys.exit(1)
    trace = uuid.UUID(error["traceId"])
    if trace.version != 4 or str(trace) != error["traceId"]:
        sys.exit(1)
    print({
        "auto_deploy_disabled": "Test auto-deployment is disabled",
        "target_busy": "an active operation holds the Test target lock",
    }[error["code"]])
except (ValueError, KeyError, RecursionError):
    sys.exit(1)
PY
  ); then
    printf 'Orbit fixed Test publication skipped (HTTP 409): %s. No deployment receipt.\n' "$reason" |
      tee -a "$GITHUB_STEP_SUMMARY"
    echo "skipped=true" >> "$GITHUB_OUTPUT"
    exit 0
  fi
fi
[[ "$status" == 2?? ]] || { echo "Orbit fixed Test publication returned HTTP $status" >&2; exit 1; }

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

jq -c --arg registeredAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg releaseId "$release" \
  --arg deploymentId "$deployment" --arg status "$state" --argjson generation "$generation" \
  '. + {schema: 1, $registeredAt, $releaseId, $deploymentId, $status, $generation}' "$payload" \
  > "$evidence"
printf 'Fixed Test publication receipt: %s\n' "$(cat "$evidence")"
