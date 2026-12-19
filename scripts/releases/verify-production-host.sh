#!/usr/bin/env bash
set -euo pipefail
trap 'echo "Production host verification failed at line $LINENO" >&2' ERR

: "${SOURCE:?Expected production host source SHA}"
repo=nexu-io/od-platform
image=ghcr.io/$repo-gateway
api=repos/$repo
[[ "$SOURCE" =~ ^[0-9a-f]{40}$ && "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "$BUILD_RUN" =~ ^[1-9][0-9]{0,14}$ && "$BUILD_ATTEMPT" =~ ^[1-9][0-9]{0,8}$ ]]
[[ "$BUILD_RUN" != "$GITHUB_RUN_ID" ]]
case "$DESTINATION" in
  app_3c25fc36b31149c5a31a993e0ab9ba64|app_134d01e0a32c4d94b14ee2371d3410e1) ;;
  *) echo "Unknown gateway destination" >&2; exit 1 ;;
esac

git merge-base --is-ancestor "$SOURCE" "$GITHUB_SHA"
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

run="$api/actions/runs/$BUILD_RUN"
attempt="$run/attempts/$BUILD_ATTEMPT"
gh api "$attempt" | jq -e --arg sha "$SOURCE" --argjson run "$BUILD_RUN" --argjson k "$BUILD_ATTEMPT" '
  .id == $run and .run_attempt == $k and .workflow_id == 443137702 and
  .status == "completed" and .conclusion == "success" and
  .repository.id == 1482228800 and .head_repository.id == 1482228800 and
  .repository.full_name == "nexu-io/od-platform" and .head_branch == "main" and .head_sha == $sha and
  .event == "workflow_dispatch" and .path == ".github/workflows/publish-gateway-image.yml" and
  any(.referenced_workflows[]; .sha == $sha and .ref == "refs/heads/main" and
    .path == ("nexu-io/od-platform/.github/workflows/production-gateway.yml@" + $sha))' >/dev/null
gh api "$attempt/jobs?per_page=100" | jq -e --arg sha "$SOURCE" --argjson run "$BUILD_RUN" --argjson k "$BUILD_ATTEMPT" '
  .total_count == (.jobs | length) and
  ([.jobs[] | select(.run_id == $run and .run_attempt == $k and .head_sha == $sha and
    .status == "completed" and .conclusion == "success") | .name] | sort) ==
    ["production / build", "production / publish"]' >/dev/null

tag="$image:prod-host-$SOURCE-$BUILD_RUN-$BUILD_ATTEMPT"
name="production-receipt-$BUILD_RUN-$BUILD_ATTEMPT"
artifact=$(gh api "$run/artifacts?name=$name" |
  jq -er --arg name "$name" --arg sha "$SOURCE" --argjson run "$BUILD_RUN" '
    select(.total_count == 1 and (.artifacts | length) == 1) | .artifacts[0] |
    select(.name == $name and .expired == false and .workflow_run.id == $run and
      .workflow_run.repository_id == 1482228800 and .workflow_run.head_repository_id == 1482228800 and
      .workflow_run.head_branch == "main" and .workflow_run.head_sha == $sha and
      (.id | type == "number" and . > 0 and . == floor) and
      (.digest | test("\\Asha256:[0-9a-f]{64}\\z"))) | [.id,.digest] | @tsv')
IFS=$'\t' read -r id checksum <<< "$artifact"
work=$(mktemp -d "$RUNNER_TEMP/verified-host.XXXXXXXX")
gh api "$api/actions/artifacts/$id/zip" > "$work/receipt.zip"
test "sha256:$(sha256sum "$work/receipt.zip" | cut -d' ' -f1)" = "$checksum"
test "$(unzip -Z1 "$work/receipt.zip")" = receipt.json
unzip -p "$work/receipt.zip" receipt.json > "$work/receipt.json"

source scripts/lib/verify-attestation.sh
verify_attestation "oci://$image@$DIGEST" production-gateway "$SOURCE" "$work/provenance.json"
jq -e --arg url "https://github.com/$repo/actions/runs/$BUILD_RUN/attempts/$BUILD_ATTEMPT" '
  any(.[].verificationResult.statement.predicate;
    .runDetails.metadata.invocationId == $url and
    .buildDefinition.externalParameters.workflow.path == ".github/workflows/publish-gateway-image.yml" and
    .buildDefinition.internalParameters.github.event_name == "workflow_dispatch" and
    .buildDefinition.internalParameters.github.repository_id == "1482228800")' "$work/provenance.json" >/dev/null

docker buildx imagetools inspect "$tag" --raw > "$work/tag-manifest"
test "sha256:$(sha256sum "$work/tag-manifest" | cut -d' ' -f1)" = "$DIGEST"
docker pull "$image@$DIGEST"
container=$(docker create "$image@$DIGEST")
trap 'docker rm "$container" >/dev/null' EXIT
docker cp "$container:/app/shell" "$work/shell"
docker cp "$container:/app/release-manifest.json" "$work/inventory.json"
jq -e '.schema == 1 and .products == {}' "$work/inventory.json" >/dev/null
mkdir "$work/compose"
git show "$SOURCE:compose/motion-pin.json" > "$work/compose/motion-pin.json"
script=$PWD/scripts/releases/production-host-receipt.sh
(cd "$work" && bash "$script" shell "$tag" "$DIGEST" "$SOURCE") > "$work/computed.json"
jq -es 'length == 2 and .[0] == .[1]' "$work/receipt.json" "$work/computed.json" >/dev/null
printf 'Verified %s at %s with artifact %s (%s)\n' "$tag" "$DIGEST" "$id" "$checksum" >> "$GITHUB_STEP_SUMMARY"
printf 'digest=%s\n' "$DIGEST" >> "$GITHUB_OUTPUT"
