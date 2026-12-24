#!/usr/bin/env bash
set -euo pipefail

tarball=$1
manifest=$(tar -xzOf "$tarball" package/package.json)
name=$(jq -er '.name | select(. == "@opendesignai/contracts" or . == "@opendesignai/shell-sdk")' <<< "$manifest")
version=$(jq -er '.version | strings | select(test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$"))' <<< "$manifest")
integrity="sha512-$(openssl dgst -sha512 -binary "$tarball" | openssl base64 -A)"
tag=$(jq -er '.publishConfig.tag | strings | select(test("[^[:space:]]"))' <<< "$manifest")

read_publication() {
  local response status
  response=$(curl --proto '=https' --tlsv1.2 --silent --show-error --max-time "$1" \
    --header "Cache-Control: no-cache" --header "Accept: application/json" \
    --write-out '\n%{http_code}' "https://registry.npmjs.org/${name//\//%2F}") || return 1
  status=${response##*$'\n'}
  if [[ "$status" == 404 && "$wait" == true ]]; then
    echo unpublished
    return
  fi
  if [[ "$status" != 200 ]]; then
    echo "::error::Registry returned HTTP $status for $name@$version." >&2
    return 1
  fi
  jq -ers --arg tag "$tag" --arg name "$name" --arg version "$version" --arg integrity "$integrity" '
    select(length == 1) | .[0] |
    select(.name == $name and (.versions | type == "object" and length > 0) and (.time | type == "object")) |
    if (.versions | has($version)) then
      .versions[$version] as $published |
      if $published.name == $name and $published.version == $version and
         $published.dist.integrity == $integrity and (.time[$version] | type == "string")
      then if .["dist-tags"][$tag] == $version then "published"
           else error("Published version does not match the expected dist-tag") end
      else error("Exact published version has a different or unverifiable identity")
      end
    elif (.time | has($version)) then error("Previously published version cannot be reused")
    else "unpublished"
    end' <<< "${response%$'\n'*}"
}

wait=false
if [[ ${2:-} == --wait ]]; then wait=true; fi
budget=${PUBLICATION_TIMEOUT:-900}
[[ "$budget" =~ ^[1-9][0-9]{0,2}$ ]] && (( budget <= 900 )) || exit 1
deadline=$((SECONDS + budget))
while true; do
  remaining=$((deadline - SECONDS))
  if (( remaining <= 0 )); then break; fi
  state=$(read_publication "$((remaining < 30 ? remaining : 30))")
  if [[ "$state" == published || "$wait" == false ]]; then
    echo "$state"
    exit 0
  fi
  remaining=$((deadline - SECONDS))
  if (( remaining <= 0 )); then break; fi
  echo "Waiting for $name@$version to appear in the registry." >&2
  sleep "$((remaining < 15 ? remaining : 15))"
done
echo "::error::Timed out waiting for $name@$version." >&2
exit 1
