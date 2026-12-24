#!/usr/bin/env bash
set -euo pipefail
shell=$1
tag=$2
digest=$3
revision=$4
variant=${5-prod-host}
[[ "$variant" == prod-host || "$variant" == prod-studio ]]
host="$shell/.od-motion-host.json"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ && "$revision" =~ ^[0-9a-f]{40}$ ]]
[[ "$tag" =~ ^ghcr\.io/nexu-io/od-platform-gateway:$variant-$revision-[0-9]+-[0-9]+$ ]]
jq -e '.repo == "nexu-io/openmotion" and (.commit | test("^[0-9a-f]{40}$"))' compose/motion-pin.json >/dev/null
jq -e '.schema == 1 and (.fingerprint | test("^[0-9a-f]{64}$")) and
  (.files | type == "object" and length > 0 and
    all(to_entries[]; (.key | test("^/assets/[a-zA-Z0-9_-]+[.]js$")) and (.value | test("^[0-9a-f]{64}$"))))' "$host" >/dev/null
jq -r '.files | to_entries[] | "\(.value)  .\(.key)"' "$host" |
  (cd "$shell" && sha256sum --check --strict --quiet -)
jq --arg tag "$tag" --arg digest "$digest" --arg platform "$revision" \
  --arg sha "$(sha256sum "$host" | cut -d' ' -f1)" --slurpfile pin compose/motion-pin.json \
  '{schema:1, tag:$tag, digest:$digest, platform:$platform, hostSha256:$sha,
    hostFingerprint:.fingerprint, sharedFiles:.files, motionPin:$pin[0], motionBundled:false}' "$host"
