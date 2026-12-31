#!/bin/bash
# Internal worker. Only immutable payloads whose SHA-256 was already resolved
# from this build's manifest/catalog are eligible for the local cache.
set -euo pipefail
digest=$1 size=$2 url=$3 target=$4 cached=""
[[ $digest =~ ^[0-9a-f]{64}$ && $size =~ ^[1-9][0-9]*$ ]]
verify() {
  [[ $(stat -c %s -- "$target") == "$size" ]] &&
    printf '%s  %s\n' "$digest" "$target" | sha256sum --check --status
}
if [[ -n ${PAC_QCOW2_CACHE_DIR:-} ]]; then
  cached=$PAC_QCOW2_CACHE_DIR/$digest
  if [[ -f $cached && ! -L $cached ]] && cp --reflink=auto -- "$cached" "$target" && verify; then
    # Cache entries are private. Preserve the modes of uncached release files.
    chmod 0644 -- "$target"
    echo "Verified cached $target"
    exit 0
  fi
fi
curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --connect-timeout 20 \
  --max-filesize "$size" "$url" -o "$target"
verify || { echo "Size or SHA256 mismatch: $target" >&2; exit 1; }
chmod 0644 -- "$target"
echo "Verified download $target"
if [[ -n ${cached:-} ]]; then
  temp=$(mktemp "$PAC_QCOW2_CACHE_DIR/.incoming.XXXXXXXX")
  trap 'rm -f -- "$temp"' EXIT
  cp --reflink=auto -- "$target" "$temp"
  mv -fT -- "$temp" "$cached"
fi
