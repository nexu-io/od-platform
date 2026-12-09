#!/usr/bin/env bash
set -euo pipefail

tarball=$1
manifest=$(tar -xzOf "$tarball" package/package.json)
name=$(jq -er '.name | select(. == "@opendesignai/contracts" or . == "@opendesignai/shell-sdk")' <<< "$manifest")
version=$(jq -er '.version | strings | select(test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$"))' <<< "$manifest")
integrity="sha512-$(openssl dgst -sha512 -binary "$tarball" | openssl base64 -A)"
registry=$(curl --proto '=https' --tlsv1.2 --fail --silent --show-error --max-time 30 \
  --header "Cache-Control: no-cache" --header "Accept: application/json" \
  "https://registry.npmjs.org/${name//\//%2F}")
jq -er --arg name "$name" --arg version "$version" --arg integrity "$integrity" '
  select(.name == $name and (.versions | type == "object" and length > 0) and (.time | type == "object")) |
  if (.versions | has($version)) then
    .versions[$version] as $published |
    if $published.name == $name and $published.version == $version and
       $published.dist.integrity == $integrity and (.time[$version] | type == "string")
    then "published"
    else error("Exact published version has a different or unverifiable identity")
    end
  elif (.time | has($version)) then error("Previously published version cannot be reused")
  else "unpublished"
  end' <<< "$registry"
