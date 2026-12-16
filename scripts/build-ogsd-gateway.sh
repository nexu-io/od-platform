#!/usr/bin/env bash
set -euo pipefail

platform=${1:?expected the platform SHA}
output=${2:?expected a fresh output directory}
[[ "$platform" =~ ^[a-f0-9]{40}$ ]]
motion=$(jq -er 'select(.repo == "nexu-io/openmotion") | .commit | select(test("^[a-f0-9]{40}$"))' compose/motion-pin.json)
jq -e --arg motion "$motion" '.sourceCommit == $motion' .compose/motion-package-sourcemaps/manifest.json >/dev/null
mkdir -m 700 "$output"
mkdir -m 700 "$output/symbols"
image="od-platform-gateway:ogsd-$platform"
docker buildx bake --allow="fs.write=$output/symbols" --file deploy/gateway-build.json \
  --set gateway.args.OD_OGSD_GAME_HOST=1 \
  --set gateway.args.OD_MOTION_TARBALL=.compose/motion.tgz \
  --set "gateway.args.OD_MOTION_SOURCE=$motion" \
  --set "gateway.args.OD_PLATFORM_SOURCE=$platform" \
  --set 'runtime.labels.org.opencontainers.image.source=https://github.com/nexu-io/od-platform' \
  --set "runtime.labels.org.opencontainers.image.revision=$platform" \
  --set "runtime.labels.ai.opendesign.motion.revision=$motion" \
  --set "runtime.tags=$image" --set runtime.output=type=docker \
  --set "symbols.output=type=local,dest=$output/symbols"
id=$(docker image inspect "$image" --format '{{.Id}}')
container=$(docker create "$id")
trap 'docker rm "$container" >/dev/null' EXIT
docker cp "$container:/app/shell" "$output/shell"
docker cp "$container:/app/release-manifest.json" "$output/inventory.json"
jq -e --arg motion "$motion" '.products["@opendesignai/motion"].source == $motion' "$output/inventory.json" >/dev/null
jq -e --arg platform "$platform" --arg motion "$motion" \
  '.sources.platform == $platform and .sources.motion == $motion' "$output/symbols/manifest.json" >/dev/null
node scripts/bind-symbols.ts "$output/symbols" "$output/shell" "$id"
node scripts/verify-remote-host.ts "$output/shell" "$output/symbols"
sha256sum "$output/shell/.od-motion-host.json"
jq -er .fingerprint "$output/shell/.od-motion-host.json"
