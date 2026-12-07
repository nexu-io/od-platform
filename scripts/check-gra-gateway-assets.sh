#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 || $# > 3 )); then
  echo "Usage: check-gra-gateway-assets.sh <lane-id> <gateway-app-id> [candidate-digest]" >&2
  exit 1
fi

lane=$1
app=$2
candidate=${3:-}
if [[ -n "$candidate" ]]; then
  [[ "$candidate" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Invalid candidate digest." >&2; exit 1; }
  manifest=$(docker buildx imagetools inspect \
    "ghcr.io/nexu-io/od-platform-gateway@$candidate" --format '{{json .Image}}')
  receipt=$(jq -er '.config.Labels["ai.opendesign.gateway.gra-predecessor"] |
    strings | select(test("^sha256:[0-9a-f]{64}$"))' <<< "$manifest") ||
    { echo "The candidate does not record a retained gr-a predecessor." >&2; exit 1; }
fi

observed=$(orbit environments versions "$lane" | jq -er --arg app "$app" '
  [.deployed[] | select(.app_id == $app and .health == "healthy") | .digest] |
  select(length == 1) | .[0] | strings | select(test("^sha256:[0-9a-f]{64}$"))') ||
  { echo "Orbit did not return one healthy deployed gateway digest." >&2; exit 1; }

if [[ -n "$candidate" && "$receipt" != "$observed" ]]; then
  printf 'Candidate retained %s, but gr-a now serves %s. Build against the current digest.\n' \
    "$receipt" "$observed" >&2
  exit 1
fi
printf '%s\n' "$observed"
