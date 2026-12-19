#!/usr/bin/env bash
set -euo pipefail
umask 077

BUILDER=${1:?expected the reviewed workflow commit}
BUILD=${2:?expected run.attempt}
DIGEST=${3:?expected the image digest}
signed=${4:?expected the downloaded receipt directory}
[[ "$BUILDER" =~ ^[0-9a-f]{40}$ && "$BUILD" =~ ^[1-9][0-9]*\.[1-9][0-9]*$ &&
   "$DIGEST" =~ ^sha256:[a-f0-9]{64}$ && "$#" == 5 && ( "$5" == --verify || "$5" == --register ) ]]
REVIEW_ID=${OD_DESIGN_TEST_GATEWAY_REVIEW_ID:?expected the approved review ID}
GITHUB_REF=refs/heads/feat/design-gateway
GITHUB_SHA=$BUILDER
repo=nexu-io/od-platform
run=${BUILD%.*}
source "$(dirname "$0")/lib/design-gateway.sh"
SOURCE=$design_source
app=$(jq -er .appId "$design_pin")
work=$(mktemp -d "${TMPDIR:?}/design-register.XXXXXXXX")
trap 'unlink "$work/test-only.json" 2>/dev/null || true; unlink "$work/image.txt" 2>/dev/null || true; rmdir "$work"' EXIT
design_review
verify_design_subjects "$DIGEST" "$BUILD" "$signed" "$work"
gh api "repos/$repo/actions/runs/$run" | jq -e --arg builder "$BUILDER" '
  .event == "workflow_dispatch" and .head_sha == $builder and .head_branch == "feat/design-gateway" and
  .path == ".github/workflows/site-merge-gateway.yml" and .conclusion == "success"' >/dev/null
gh api "repos/$repo/actions/runs/$run/jobs?filter=latest&per_page=100" |
  jq -e --arg attempt "${BUILD#*.}" '
    .total_count == (.jobs | length) and
    any(.jobs[]; .name == "publish" and .conclusion == "success" and (.run_attempt|tostring) == $attempt) and
    any(.jobs[]; .conclusion == "success" and any(.steps[]?;
      .name == "Write and read back only the isolated shell archive" and .conclusion == "success"))' >/dev/null
echo "Verified fixed Design Test archive and signatures for $BUILD at $DIGEST"
[[ "$5" == --register ]] || exit 0

IFS= read -r token
[[ -n "$token" && "$token" != *[[:space:]]* ]]
orbit tokens list | jq -e --arg app "$app" --rawfile hash <(printf '%s' "$token" | sha256sum) '
  [.items[] | select(.token_hash == ($hash | split(" ")[0]))] |
  length == 1 and (.[0] | (.expires_at | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) as $expiry |
    .app_id == $app and .environment_id == "test" and (.scopes_json | fromjson) == ["build"] and
    .revoked_at == null and $expiry > now and $expiry <= now + 86400)' >/dev/null
id="$repo:$BUILD:test-only"
payload=$(jq -ce --arg app "$app" --arg buildId "$id" --arg buildUrl "https://github.com/$repo/actions/runs/$run" '
  select(.appId == $app) | {appId,sourceRef,sourceSha,$buildId,$buildUrl,
    artifact:{kind:"container",uri:("ghcr.io/nexu-io/od-platform-gateway@" + .digest),digest:.digest}}' "$work/test-only.json")
printf 'Authorization: Bearer %s\n' "$token" |
  curl --disable --silent --show-error --fail --max-time 30 --header @- --header "Idempotency-Key: $id" \
    --json "$payload" https://orbit.powerformer.com/api/automation/v1/releases |
  jq -ers 'select(length == 1) | .[0].id | strings | select(test("\\Arel_[A-Za-z0-9_-]+\\z"))'
