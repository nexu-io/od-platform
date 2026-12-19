#!/usr/bin/env bash

design_pin=$(dirname "${BASH_SOURCE[0]}")/design-gateway.json
design_source=$(jq -er .source "$design_pin") || return 1
design_tree=$(jq -er .tree "$design_pin") || return 1

design_review() {
  local query response
  [[ "$SOURCE" == "$design_source" && "${REVIEW_ID:-}" =~ ^[1-9][0-9]*$ &&
     "$GITHUB_REF" == refs/heads/feat/design-gateway &&
     "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ && "$GITHUB_SHA" == "$BUILDER" ]] || return 1
  query=$(cat <<'GRAPHQL'
    query {
      repository(owner:"nexu-io", name:"od-platform") {
        sourcePr: pullRequest(number:400) {
          state baseRefName headRepository { nameWithOwner }
          mergeCommit { oid }
          commits(first:100) {
            pageInfo { hasNextPage }
            nodes { commit { oid tree { oid } } }
          }
        }
        sync: pullRequest(number:410) {
          state baseRefName headRefOid headRepository { nameWithOwner }
          mergeCommit {
            oid tree { oid }
            parents(first:3) { nodes { oid tree { oid } } }
          }
        }
        pullRequest(number:356) {
          state isDraft reviewDecision baseRefName headRepository { nameWithOwner }
          headRef { name target { ... on Commit {
            oid tree { oid }
          } } }
          latestOpinionatedReviews(first:100, writersOnly:true) {
            pageInfo { hasNextPage }
            nodes { state databaseId author { login } commit { oid } }
          }
        }
      }
    }
GRAPHQL
  )
  response=$(gh api graphql -f query="$query") || return 1
  jq -e --arg sha "$SOURCE" --arg tree "$design_tree" --arg builder "$BUILDER" --arg review "$REVIEW_ID" '
    select(.errors == null) | .data.repository | .sourcePr as $source | .sync as $sync | .pullRequest |
    all(($source, $sync); .state == "MERGED" and .baseRefName == "feat/design-gateway" and
      .headRepository.nameWithOwner == "nexu-io/od-platform") and
    $source.mergeCommit.oid == "6f7ba427cf797abe86332cbced249f9ad59e31ed" and
    $source.commits.pageInfo.hasNextPage == false and
    any($source.commits.nodes[]; .commit.oid == $sha and .commit.tree.oid == $tree) and
    $sync.mergeCommit.oid == $builder and
    ($sync.mergeCommit.parents.nodes | map(.oid)) == [$source.mergeCommit.oid, $sync.headRefOid] and
    $sync.mergeCommit.parents.nodes[1].tree.oid == $sync.mergeCommit.tree.oid and
    .state == "OPEN" and .isDraft == false and .baseRefName == "feat/design-release" and
    .headRepository.nameWithOwner == "nexu-io/od-platform" and .headRef.name == "feat/design-gateway" and
    .headRef.target.oid == $builder and .headRef.target.tree.oid == $sync.mergeCommit.tree.oid and
    (.headRef.target.tree.oid | test("^[0-9a-f]{40}$")) and
    (.reviewDecision == "APPROVED" or (has("reviewDecision") and .reviewDecision == null)) and
    .latestOpinionatedReviews.pageInfo.hasNextPage == false and
    all(.latestOpinionatedReviews.nodes[]; .state != "CHANGES_REQUESTED") and
    any(.latestOpinionatedReviews.nodes[]; .state == "APPROVED" and (.databaseId | tostring) == $review and
      .author.login == "open-design-crew" and .commit.oid == $builder)' <<< "$response" >/dev/null
}

design_receipts() {
  local digest=$1 run=$2 archive=$3 out=$4 motion sha fingerprint hash
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ && "$run" =~ ^[1-9][0-9]*\.[1-9][0-9]*$ ]] || return 1
  [[ "$SOURCE" == "$design_source" && "${REVIEW_ID:-}" =~ ^[1-9][0-9]*$ ]] || return 1
  motion=$(jq -er .commit "$(dirname "${BASH_SOURCE[0]}")/../../compose/motion-pin.json") || return 1
  hash=$(sha256sum "$archive" | cut -d' ' -f1) || return 1
  sha=$(tar -xOf "$archive" .od-motion-host.json | sha256sum | cut -d' ' -f1) || return 1
  fingerprint=$(tar -xOf "$archive" .od-motion-host.json | jq -er .fingerprint) || return 1
  [[ "$motion" =~ ^[0-9a-f]{40}$ && "$fingerprint" =~ ^[0-9a-f]{64}$ ]] || return 1
  printf 'Design gateway %s\nPlatform %s\nMotion %s\nHost SHA-256 %s\nHost fingerprint %s\n' \
    "$digest" "$SOURCE" "$motion" "$sha" "$fingerprint" > "$out/image.txt" || return 1
  jq -cnS --slurpfile pin "$design_pin" --arg sourceTree "$design_tree" --arg reviewId "$REVIEW_ID" \
    --arg sourceRef "$GITHUB_REF" --arg sourceSha "$SOURCE" --arg builder "$GITHUB_SHA" \
    --arg digest "$digest" --arg shellSha256 "$hash" --arg run "$run" \
    --arg motionSha "$motion" --arg hostSha256 "$sha" --arg hostFingerprint "$fingerprint" \
    '{scope:"test-only", host:$pin[0].host, appId:$pin[0].appId,
      tag:("test-only-feat-design-gateway-" + $sourceSha), prefix:("fixed-design-shell/test/" + $sourceSha + "/"),
      $sourceRef, $sourceSha, $sourceTree, $reviewId, $builder, $digest, $shellSha256, $run, $motionSha, $hostSha256, $hostFingerprint}' > "$out/test-only.json"
}

verify_design_subjects() {
  local digest=$1 run=$2 dir=$3 expected=$4 subject
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ && "$GITHUB_REF" == refs/heads/feat/design-gateway &&
     "$BUILDER" =~ ^[0-9a-f]{40}$ && "$GITHUB_SHA" == "$BUILDER" ]] || return 1
  for subject in "$dir/test-only.json" "$dir/image.txt" "$dir/shell.tar" "oci://ghcr.io/nexu-io/od-platform-gateway@$digest"; do
    gh attestation verify "$subject" --repo nexu-io/od-platform \
      --cert-identity "https://github.com/nexu-io/od-platform/.github/workflows/site-merge-gateway.yml@$GITHUB_REF" \
      --source-ref "$GITHUB_REF" --source-digest "$BUILDER" \
      --deny-self-hosted-runners --predicate-type https://slsa.dev/provenance/v1 >/dev/null || return 1
  done
  design_receipts "$digest" "$run" "$dir/shell.tar" "$expected" || return 1
  cmp "$expected/test-only.json" "$dir/test-only.json" && cmp "$expected/image.txt" "$dir/image.txt"
}
