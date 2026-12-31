#!/usr/bin/env bash

studio_main_source() {
  [[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_WORKFLOW_REF" == nexu-io/od-platform/.github/workflows/publish-gateway-image.yml@refs/heads/main ]] || return 1
  [[ "$STUDIO_SOURCE" =~ ^[0-9a-f]{40}$ && "$STUDIO_SOURCE" == "$GITHUB_SHA" ]] || return 1
}

studio_build_arg() {
  studio_main_source || return 1
  grep -Fxq 'ARG OD_STUDIO_GATEWAY=0' Dockerfile || return 1
  printf '%s\n' OD_STUDIO_GATEWAY=1
}

studio_verify_bundle() {
  grep -Fq 'OD_STUDIO_SAME_SITE_SIGNING_KEY' "$1" || return 1
  grep -Fq 'sameSiteRouter' "$1" || return 1
  grep -Fq 'studio-origin.open-design.ai' "$1" || return 1
  if grep -Eq 'sameSiteOrigin|OD_STUDIO_ONLY|OD_STUDIO_GATEWAY|OD_SM_TEST_GATEWAY|OD_INCLUDE_SAME_SITE|OD_PROD_REMOTE_HOST' "$1"; then
    return 1
  else
    test "$?" = 1
  fi
}

studio_receipt() {
  studio_main_source || return 1
  local repository=ghcr.io/nexu-io/od-platform-gateway
  [[ "$GITHUB_RUN_ID" =~ ^[1-9][0-9]*$ && "$GITHUB_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || return 1
  [[ "$2" == "$repository:prod-studio-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" ]] || return 1
  bash scripts/releases/production-host-receipt.sh "$1" "$2" "$3" "$GITHUB_SHA" prod-studio |
    jq -e --arg buildId "nexu-io/od-platform:$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT" \
      --arg buildUrl "https://github.com/nexu-io/od-platform/actions/runs/$GITHUB_RUN_ID" \
      --arg image "$repository" '. + {
        destination: "od-platform-gateway-studio",
        release: {sourceRef:"refs/heads/main", sourceSha:.platform, $buildId, $buildUrl,
          artifact:{kind:"container", digest:.digest, uri:($image + "@" + .digest)}}
      }'
}
