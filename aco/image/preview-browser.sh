#!/bin/bash
# Download the headless browser this checkout's ACO pins, laid out as <NEW_DIR>/<version>/.
# ACO finds it under ~/.t3/tools/chrome-headless-shell/linux64 and skips its own download.
set -euo pipefail
die() { echo "$*" >&2; exit 1; }
[[ $# == 1 && ! -e $1 ]] || die "usage: bash preview-browser.sh NEW_DIR"
source="$(cd "$(dirname "$0")" && pwd)/../server/src/preview/PreviewBrowser.ts"
version=$(sed -nE 's/^export const VERSION = "([0-9.]+)";$/\1/p' "$source")
pin=$(sed -n '/^  linux64: {$/,/^  },$/p' "$source")
bytes=$(sed -nE 's/^ +bytes: ([0-9_]+),$/\1/p' <<<"$pin" | tr -d _)
sha=$(sed -nE 's/^ +sha256: "([0-9a-f]{64})",$/\1/p' <<<"$pin")
[[ $version =~ ^[0-9]+(\.[0-9]+){3}$ && $bytes =~ ^[0-9]+$ && $sha =~ ^[0-9a-f]{64}$ ]] ||
  die "cannot read the pinned headless browser from PreviewBrowser.ts"
[[ ${PAC_PREVIEW_BROWSER_PIN_ONLY:-0} != 1 ]] || { echo "$version $bytes $sha"; exit 0; }
mkdir "$1"
cd "$1"
curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 --max-filesize "$bytes" -o browser.zip \
  "https://storage.googleapis.com/chrome-for-testing-public/$version/linux64/chrome-headless-shell-linux64.zip"
echo "$sha  browser.zip" | sha256sum --check --status || die "headless browser checksum mismatch"
python3 -I -m zipfile -t browser.zip >/dev/null
unzip -q browser.zip 'chrome-headless-shell-linux64/*'
mv chrome-headless-shell-linux64 "$version"
rm browser.zip
test -x "$version/chrome-headless-shell"
printf '%s\n' "$version" >version
