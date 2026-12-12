#!/usr/bin/env bash
set -euo pipefail

tarball=${1:?usage: bash scripts/smoke-motion.sh <motion.tgz> [Playwright options]}
shift
unset OD_SMOKE_BASE_URL OD_SMOKE_IMAGE OD_SMOKE_STORAGE_STATE OD_SMOKE_PROJECT_ID \
  OD_SMOKE_REGISTRY_PATH OD_MOTION_STORE OD_SMOKE_REQUIRE_CAPABILITY OD_SMOKE_COMPATIBILITY \
  OD_SMOKE_VIEW_PROBE OD_PUBLIC_PARITY
mkdir -p .compose
output=$(mktemp -d .compose/motion-smoke.XXXXXXXX)
trap 'rm -rf -- "$output"' EXIT
VITE_OD_DIAGNOSTICS=1 VITE_OD_VIEW_PROBE=0 pnpm compose:motion --tarball "$tarball" \
  --out-dir "$output/dist" --symbols-dir "$output/symbols"
OD_SMOKE_SHELL_DIR="$output/dist" pnpm e2e:motion "$@"
