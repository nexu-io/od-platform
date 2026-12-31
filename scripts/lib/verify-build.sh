#!/usr/bin/env bash

verify_build_run() {
  local workflow=$1 event=$2 sha=$3 run=$4 attempt=$5
  [[ "$sha" =~ ^[0-9a-f]{40}$ && "$run" =~ ^[1-9][0-9]{0,14}$ && "$attempt" =~ ^[1-9][0-9]{0,8}$ ]] || return 1
  local response
  response=$(gh api "repos/nexu-io/od-platform/actions/runs/$run/attempts/$attempt" --hostname github.com) || return 1
  jq -es --arg sha "$sha" --argjson run "$run" --argjson attempt "$attempt" \
    --arg event "$event" --arg path ".github/workflows/$workflow.yml" '
    select(length == 1) | .[0] |
    select(.id == $run and .run_attempt == $attempt and .path == $path and .event == $event and
      .status == "completed" and .conclusion == "success" and
      .repository.id == 1482228800 and .head_repository.id == 1482228800 and
      .repository.full_name == "nexu-io/od-platform" and .head_branch == "main" and .head_sha == $sha)' <<< "$response"
}

build_artifact() {
  local run=$1 sha=$2 name=$3 response
  response=$(gh api "repos/nexu-io/od-platform/actions/runs/$run/artifacts?name=$name" --hostname github.com) || return 1
  jq -ers --arg name "$name" --arg sha "$sha" --argjson run "$run" '
    select(length == 1) | .[0] |
    select(.total_count == 1 and (.artifacts | length) == 1) | .artifacts[0] |
    select(.name == $name and .expired == false and .workflow_run.id == $run and
      .workflow_run.repository_id == 1482228800 and .workflow_run.head_repository_id == 1482228800 and
      .workflow_run.head_branch == "main" and .workflow_run.head_sha == $sha and
      (.id | type == "number" and . > 0 and . == floor) and
      (.digest | test("\\Asha256:[0-9a-f]{64}\\z"))) | [.id,.digest] | @tsv' <<< "$response"
}

verify_registry_digest() {
  local tag=$1 expected=$2 hash
  [[ "$expected" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  hash=$(set -o pipefail; docker buildx imagetools inspect "$tag" --raw | sha256sum) || return 1
  test "sha256:${hash%% *}" = "$expected"
}

verify_main_build() {
  [[ "$GITHUB_REPOSITORY" == nexu-io/od-platform && "$GITHUB_REPOSITORY_ID" == 1482228800 &&
     "$GITHUB_REF" == refs/heads/main && "$GITHUB_WORKFLOW_REF" == "$GITHUB_REPOSITORY/.github/workflows/$1.yml@$GITHUB_REF" &&
     "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ && "$GITHUB_RUN_ID" =~ ^[1-9][0-9]{0,14}$ &&
     "$GITHUB_RUN_ATTEMPT" =~ ^[1-9][0-9]{0,8}$ &&
     ( "$GITHUB_EVENT_NAME" == workflow_dispatch || ( "$2" == push && "$GITHUB_EVENT_NAME" == push ) ) ]]
}

verify_gateway_build() {
  local producer=$1 source=$2 caller=publish-gateway-image event=push
  local prefix attempt
  if [[ "$producer" == publish-staging-release ]]; then caller=$producer; event=workflow_dispatch; fi
  verify_main_build "$caller" "$event" || return 1
  prefix="$producer:$GITHUB_EVENT_NAME:$source:$GITHUB_REPOSITORY:$GITHUB_RUN_ID."
  attempt=${VERIFIED_BUILD:-}
  attempt=${attempt#"$prefix"}
  attempt=${attempt%%:*}
  [[ "$GITHUB_SERVER_URL" == https://github.com && "$source" == "$GITHUB_SHA" &&
     "$attempt" =~ ^[1-9][0-9]{0,8}$ && "$attempt" -le "$GITHUB_RUN_ATTEMPT" &&
     -z "${ORBIT_RELEASE_BUILD_URL+x}" &&
     "${VERIFIED_BUILD:-}" == "$prefix$attempt:$DIGEST" ]] || return 1
  if [[ "$producer" == production-gateway ]]; then
    test "${ORBIT_RELEASE_BUILD_ID:-}" = "$GITHUB_REPOSITORY:$GITHUB_RUN_ID.$attempt"
  else
    test -z "${ORBIT_RELEASE_BUILD_ID+x}"
  fi
}

verify_bootstrap() {
  local run=48018245129 sha=2274dbfe032efbcfb602c6eb1011eed13a6ee287
  verify_main_build publish-gateway-image workflow_dispatch || return 1
  [[ "$1" == "$sha" && "$ORBIT_RELEASE_BUILD_ID" == "nexu-io/od-platform:$run.1" &&
     "$ORBIT_RELEASE_BUILD_URL" == "https://github.com/nexu-io/od-platform/actions/runs/$run" &&
     "$DIGEST" == sha256:e5efb81189caad8a8f94a30bc0b8935e5db4de6c8eaf73ec4a9b0b270d33876c &&
     "$ARCHIVED_DIGEST" == "$DIGEST" ]] || return 1
  verify_build_run publish-gateway-image workflow_dispatch "$sha" "$run" 1 >/dev/null || return 1
  verify_registry_digest "ghcr.io/nexu-io/od-platform-gateway:run-$run-1" "$DIGEST"
}

record_gateway_build() {
  local producer=$1 tag=$2 expected=$3
  if [[ "$producer" == publish-staging-release ]]; then
    verify_main_build "$producer" workflow_dispatch || return 1
  else
    verify_main_build publish-gateway-image push || return 1
  fi
  verify_registry_digest "$tag" "$expected" || return 1
  echo "verified=$producer:$GITHUB_EVENT_NAME:$GITHUB_SHA:$GITHUB_REPOSITORY:$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT:$expected" >> "$GITHUB_OUTPUT"
}
