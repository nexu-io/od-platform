#!/usr/bin/env bash
set -euo pipefail

version=1.42.0
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    platform=linux_amd64
    digest=38e86350eac8a1cb6e0dfe2e87b0fee04ebb44f552e2db693ce7284cbaed9462
    ;;
  Darwin-arm64|Darwin-x86_64)
    platform=darwin_all
    digest=3c07a587a766a391bbf13cae77458ae41d139280f226ea9df02ec49138e644f8
    ;;
  *) echo "Unsupported oasdiff platform" >&2; exit 1 ;;
esac
dir=$1
mkdir -p "$dir"
archive="oasdiff_${version}_${platform}.tar.gz"
stage=$(mktemp -d "$dir/.oasdiff.XXXXXX")
trap 'rm -rf "$stage"' EXIT
curl --fail --silent --show-error --location --retry 2 --proto '=https' --tlsv1.2 --max-time 60 \
  "https://github.com/oasdiff/oasdiff/releases/download/v$version/$archive" -o "$stage/$archive"
if command -v sha256sum >/dev/null; then check=(sha256sum -c -); else check=(shasum -a 256 -c -); fi
printf '%s  %s\n' "$digest" "$stage/$archive" | "${check[@]}"
tar -xzf "$stage/$archive" -C "$stage" oasdiff
test "$("$stage/oasdiff" --version)" = "oasdiff version $version"
mv "$stage/$archive" "$dir/$archive"
mv "$stage/oasdiff" "$dir/oasdiff"
