#!/usr/bin/env bash

site_merge_ref() {
  local sha=$1 branch=$2 query response ref
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  query=$(cat <<'GRAPHQL'
    query($oid: GitObjectID!) {
      repository(owner:"nexu-io", name:"od-platform") {
        object(oid:$oid) { ... on Commit {
          associatedPullRequests(first:100) {
            totalCount
            nodes {
              state isDraft reviewDecision headRepository { nameWithOwner }
              headRef { name target { oid } }
              latestOpinionatedReviews(first:100, writersOnly:true) {
                pageInfo { hasNextPage }
                nodes { state commit { oid } }
              }
            }
          }
        } }
      }
    }
GRAPHQL
  )
  response=$(gh api graphql -f oid="$sha" -f query="$query") || return 1
  ref=$(jq -er --arg sha "$sha" --arg branch "$branch" '
      select(.errors == null) | .data.repository.object.associatedPullRequests |
      select(.totalCount == (.nodes | length)) | [.nodes[] |
        select(.state == "OPEN" and .isDraft == false and
          .headRepository.nameWithOwner == "nexu-io/od-platform" and .headRef.target.oid == $sha) |
        select(.headRef.name | if $branch == "" then test("\\Afeat/site-merge-[A-Za-z0-9._-]+\\z")
                                else . == $branch end)] |
      select(length == 1) | .[0] |
      select(.latestOpinionatedReviews.pageInfo.hasNextPage == false and
        (.reviewDecision == "APPROVED" or
          (has("reviewDecision") and .reviewDecision == null and
           all(.latestOpinionatedReviews.nodes[]; .state != "CHANGES_REQUESTED"))) and
        any(.latestOpinionatedReviews.nodes[]; .state == "APPROVED" and .commit.oid == $sha)) |
      "refs/heads/" + .headRef.name' <<< "$response") || return 1
  site_merge_tag "$ref" "$sha" >/dev/null || return 1
  printf '%s\n' "$ref"
}

site_merge_tag() {
  local ref=$1 sha=$2
  [[ "$ref" =~ ^refs/heads/[a-zA-Z0-9._/-]+$ && "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  local branch=${ref#refs/heads/}
  [[ "$branch" != main && "$branch" != refs/* ]] || return 1
  git check-ref-format "$ref" || return 1
  local tag="test-only-${branch//\//-}-$sha"
  [[ ${#tag} -le 128 ]] || return 1
  printf '%s\n' "$tag"
}

site_merge_receipt() {
  local tag
  tag=$(site_merge_tag "$1" "$2") || return 1
  [[ "$3" =~ ^sha256:[0-9a-f]{64}$ && "$4" == app_c9df48f012a94294ae96abc09badf1c5 ]] || return 1
  jq -cnS --arg sourceRef "$1" --arg sourceSha "$2" --arg digest "$3" --arg appId "$4" --arg tag "$tag" \
    '{scope:"test-only", host:"opengame-gw-sm.open-design.powerformer.net", $appId, $sourceRef, $sourceSha, $digest, $tag}'
}
