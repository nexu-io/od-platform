#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

work=$(mktemp -d)
image_a="od-release-e2e:$(basename "$work" | tr "[:upper:]" "[:lower:]")-a"
image_b="${image_a%-a}-b"
trap 'docker image rm "$image_a" "$image_b" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
mkdir "$work/source"
git ls-files --cached --others --exclude-standard -z | tar -cf "$work/source.tar" --null -T -
tar -xf "$work/source.tar" -C "$work/source"

args=(--load --provenance=false)
if [[ -n "${OD_RELEASE_TEST_MOTION_TARBALL:-}" ]]; then
  mkdir "$work/source/.compose"
  cp "$OD_RELEASE_TEST_MOTION_TARBALL" "$work/source/.compose/motion.tgz"
  args+=(--build-arg OD_MOTION_TARBALL=.compose/motion.tgz)
  if [[ -n "${OD_RELEASE_TEST_MOTION_SOURCE:-}" ]]; then
    args+=(--build-arg "OD_MOTION_SOURCE=$OD_RELEASE_TEST_MOTION_SOURCE")
  fi
fi

build() {
  docker buildx build "${args[@]}" \
    --tag "$1" --metadata-file "$2" "$work/source"
}

build "$image_a" "$work/a.json"
node --input-type=module - "$work/source/apps/shell/src/i18n/locales/fr.json" "$work/source/apps/shell/src/i18n/locales/de.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
for (const file of process.argv.slice(2)) {
  const locale = JSON.parse(readFileSync(file, "utf8"));
  locale.shell.Appearance += " B";
  writeFileSync(file, JSON.stringify(locale));
}
JS
build "$image_b" "$work/b.json"

if [[ -e "$HOME/code/.repro/perf-window.lock" ]]; then
  echo "A local performance measurement window is active; waiting to start Chromium."
  waitfor --fail --timeout 20m -- test -e "$HOME/code/.repro/perf-window.lock"
fi

OD_RELEASE_TEST_IMAGE_A="$image_a" OD_RELEASE_TEST_IMAGE_B="$image_b" \
  OD_RELEASE_TEST_DIGEST_A="$(jq -er '."containerimage.digest"' "$work/a.json")" \
  OD_RELEASE_TEST_DIGEST_B="$(jq -er '."containerimage.digest"' "$work/b.json")" \
  pnpm --filter @opendesignai/e2e exec playwright test -c playwright.release.config.ts
