#!/usr/bin/env bash
# CI only. A private repository needs a separate, approved read-only acquisition job.
set -euo pipefail
commit=${1:?expected a reviewed Motion commit}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || exit 1
jq -e --arg sha "$commit" '.repo == "nexu-io/openmotion" and .commit == $sha' compose/motion-pin.json >/dev/null ||
  jq -e --arg sha "$commit" '.previousMotionCommit == $sha' compose/compat-matrix.json >/dev/null

# Ignore inherited credential helpers, URL rewrites, prompts and auth headers.
mkdir -p .cache
[[ ! -L .cache ]] || exit 1
mkdir .cache/openmotion
cd .cache/openmotion
public_git() {
  env -i PATH="$PATH" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
    git -c http.followRedirects=false -c credential.helper= "$@"
}
public_git init -q
public_git fetch --no-tags --no-recurse-submodules --depth=1 \
  https://github.com/nexu-io/openmotion.git "$commit"
[[ $(public_git rev-parse 'FETCH_HEAD^{commit}') == "$commit" ]] || exit 1
public_git checkout -q --detach "$commit"
[[ $(public_git rev-parse HEAD) == "$commit" ]] || exit 1
