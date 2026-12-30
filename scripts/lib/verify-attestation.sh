#!/usr/bin/env bash

verify_attestation() {
  local subject="$1" workflow="$2" source="$3"
  [[ "$source" =~ ^[0-9a-f]{40}$ ]] || return 1
  local -a format=()
  if [[ -n "${4:-}" ]]; then format=(--format json); fi
  gh attestation verify "$subject" \
    --repo nexu-io/od-platform \
    --cert-identity "https://github.com/nexu-io/od-platform/.github/workflows/$workflow.yml@refs/heads/main" \
    --source-ref refs/heads/main --source-digest "$source" \
    --deny-self-hosted-runners --predicate-type https://slsa.dev/provenance/v1 "${format[@]}" > "${4:-/dev/null}"
}

verify_gateway_run() {
  local event="${GITHUB_EVENT_NAME:-workflow_dispatch}"
  [[ "$event" == workflow_dispatch || "$event" == push ]] || return 1
  jq -e --arg event "$event" --arg url "https://github.com/nexu-io/od-platform/actions/runs/$2/attempts/$3" '
  any(.[].verificationResult.statement.predicate;
    .runDetails.metadata.invocationId == $url and
    .buildDefinition.externalParameters.workflow.path == ".github/workflows/publish-gateway-image.yml" and
    .buildDefinition.internalParameters.github.event_name == $event and
    .buildDefinition.internalParameters.github.repository_id == "1482228800")' "$1" >/dev/null
}
