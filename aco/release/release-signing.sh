#!/usr/bin/env bash
# Ed25519 signatures for ACO release manifests, in the format pac-node's releases already use
# (shared/pac-node/cmd/pac-node-release): the key file holds the base64 32-byte private seed, the
# public key is the base64 32-byte key, and manifest.sig is the base64 signature of the exact bytes
# of manifest.json plus a newline. Only openssl (1.1.1 or newer) is needed, here and on the cloud
# computer (aco/image/bootstrap.sh verifies with it). How to set it up: docs/release-distribution.md.
#
#   release-signing.sh keygen FILE               new key: private seed to FILE (0600), public key printed
#   release-signing.sh public                    public key of the seed on stdin
#   release-signing.sh sign MANIFEST > SIG       sign with the seed in $PAC_RELEASE_SIGNING_KEY
#   release-signing.sh verify PUBLIC MANIFEST SIG
#
# The private seed never goes into the repository; CI reads it from the PAC_RELEASE_SIGNING_KEY secret.
set -euo pipefail

# DER prefixes of an Ed25519 PKCS#8 private key and SubjectPublicKeyInfo; the 32 key bytes follow.
PRIVATE_DER='\x30\x2e\x02\x01\x00\x30\x05\x06\x03\x2b\x65\x70\x04\x22\x04\x20'
PUBLIC_DER='\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'

die() { echo "release-signing: $*" >&2; exit 1; }
b64d() { tr -d '[:space:]' | openssl base64 -d -A; }

work="$(umask 077 && mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Writes the private key (DER) for the base64 seed on stdin to $work/key.der.
private_key() {
  b64d > "$work/seed" 2>/dev/null || die "the key is not base64"
  [ "$(wc -c < "$work/seed" | tr -d ' ')" = 32 ] || die "the key is not a 32-byte Ed25519 seed"
  { printf '%b' "$PRIVATE_DER"; cat "$work/seed"; } > "$work/key.der"
  rm -f "$work/seed"
}
public_of_private() {
  openssl pkey -inform DER -in "$work/key.der" -pubout -outform DER | tail -c 32 | openssl base64 -A
  echo
}

case "${1:-}" in
  keygen)
    file="${2:?usage: release-signing.sh keygen FILE}"
    [ ! -e "$file" ] || die "$file already exists; a new key would orphan every computer that trusts the old one"
    openssl genpkey -algorithm ed25519 -outform DER -out "$work/key.der" 2>/dev/null
    # The seed is the last 32 bytes of the PKCS#8 encoding.
    mkdir -p "$(dirname "$file")"
    (umask 077 && tail -c 32 "$work/key.der" | openssl base64 -A > "$file" && echo >> "$file")
    public_of_private
    ;;
  public)
    private_key
    public_of_private
    ;;
  sign)
    manifest="${2:?usage: release-signing.sh sign MANIFEST}"
    [ -n "${PAC_RELEASE_SIGNING_KEY:-}" ] || die "PAC_RELEASE_SIGNING_KEY is not set"
    printf '%s' "$PAC_RELEASE_SIGNING_KEY" | private_key
    openssl pkeyutl -sign -inkey "$work/key.der" -keyform DER -rawin -in "$manifest" -out "$work/sig"
    openssl base64 -A < "$work/sig"
    echo
    ;;
  verify)
    public="${2:?usage: release-signing.sh verify PUBLIC MANIFEST SIG}" manifest="${3:?}" sig="${4:?}"
    printf '%s' "$public" | b64d > "$work/pub" 2>/dev/null || die "the public key is not base64"
    [ "$(wc -c < "$work/pub" | tr -d ' ')" = 32 ] || die "the public key is not 32 bytes"
    { printf '%b' "$PUBLIC_DER"; cat "$work/pub"; } > "$work/pub.der"
    b64d < "$sig" > "$work/sig" 2>/dev/null || die "the signature is not base64"
    openssl pkeyutl -verify -pubin -inkey "$work/pub.der" -keyform DER -rawin -in "$manifest" -sigfile "$work/sig" >/dev/null 2>&1 \
      || die "the signature of $manifest does not match"
    echo "verified"
    ;;
  *) die "usage: release-signing.sh keygen FILE | public < SEED | sign MANIFEST | verify PUBLIC MANIFEST SIG" ;;
esac
