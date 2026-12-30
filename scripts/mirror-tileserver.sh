#!/bin/sh
# Copies the tileserver-rs image pinned in resolve-sources.sh from upstream to the mirror, every
# platform, unchanged, and checks that the digest stayed the same. Does nothing when the mirror
# already has it. Needs `docker login ghcr.io` with write access; the workflow
# .github/workflows/mirror-tileserver.yml runs it, by hand it is only a fallback.
set -eu

pins=$(dirname "$0")/resolve-sources.sh
digest=$(sed -n 's/^TILESERVER_DIGEST=\(sha256:[0-9a-f]\{64\}\)$/\1/p' "$pins")
version=$(sed -n 's/^TILESERVER_IMAGES=.*vinayakkulkarni\/tileserver-rs:\([0-9][0-9.]*\)@.*/\1/p' "$pins")
if [ -z "$digest" ] || [ -z "$version" ]; then
  echo "No tileserver-rs version and digest found in $pins" >&2; exit 1
fi

source=ghcr.io/vinayakkulkarni/tileserver-rs@$digest
target=${MIRROR_IMAGE:-ghcr.io/vectormapforge/tileserver-rs}:$version

digest_of() {
  docker buildx imagetools inspect "$1" 2>/dev/null | sed -n 's/^Digest:[[:space:]]*//p' | head -n 1
}

if [ "$(digest_of "$target")" = "$digest" ]; then
  echo "$target is already $digest"; exit 0
fi

docker buildx imagetools create --tag "$target" "$source"

copied=$(digest_of "$target")
if [ "$copied" != "$digest" ]; then
  echo "$target is ${copied:-missing}, not the pinned $digest" >&2; exit 1
fi
echo "Copied $source to $target"
