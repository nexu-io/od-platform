#!/usr/bin/env bash
set -euo pipefail
SOURCE=$1
[[ "$SOURCE" =~ ^[0-9a-f]{40}$ ]]
query=$(cat <<'GRAPHQL'
  query($oid: GitObjectID!) {
    repository(owner:"nexu-io", name:"od-platform") {
      object(oid:$oid) { ... on Commit {
        associatedPullRequests(first:100) {
          nodes {
            merged baseRefName mergeCommit { oid } headRefOid reviewDecision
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
gh api graphql -f oid="$SOURCE" -f query="$query" | jq -e --arg sha "$SOURCE" '
    .errors == null and any(.data.repository.object.associatedPullRequests.nodes[];
      .headRefOid as $head | ($head | test("^[0-9a-f]{40}$")) and
      .merged == true and .baseRefName == "main" and .mergeCommit.oid == $sha and
      (.reviewDecision == "APPROVED" or .reviewDecision == null) and
      .latestOpinionatedReviews.pageInfo.hasNextPage == false and
      all(.latestOpinionatedReviews.nodes[]; .state != "CHANGES_REQUESTED") and
      any(.latestOpinionatedReviews.nodes[]; .state == "APPROVED" and .commit.oid == $head))' >/dev/null
