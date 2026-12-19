#!/usr/bin/env bash

verify_attestation() {
  local subject="$1" workflow="$2" source="$3" ref="${4:-refs/heads/main}"
  [[ "$source" =~ ^[0-9a-f]{40}$ ]] || return 1
  if [[ "$ref" != refs/heads/main ]]; then
    [[ "$workflow" == build-test-app && "$ref" == refs/heads/feat/design-gateway && "${APP:-}" == design ]] || return 1
  fi
  gh attestation verify "$subject" \
    --repo nexu-io/od-platform \
    --cert-identity "https://github.com/nexu-io/od-platform/.github/workflows/$workflow.yml@$ref" \
    --source-ref "$ref" --source-digest "$source" \
    --deny-self-hosted-runners --predicate-type https://slsa.dev/provenance/v1 >/dev/null
}
