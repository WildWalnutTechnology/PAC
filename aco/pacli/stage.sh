#!/usr/bin/env bash
# Stage pacli for the ACO archive (pac-pacli/): the Pi release pinned in package-lock.json, named
# pacli (brand.ts), and pacli's own source run by the image's Node. Build in an empty directory.
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd)"
target="${1:?output directory required}"
mkdir "$target"
cp "$source_dir"/package{,-lock}.json "$source_dir/brand.ts" "$target/"
cp -R "$source_dir/bin" "$source_dir/src" "$target/"
rm -f "$target"/src/*.test.ts
npm --prefix "$target" ci --ignore-scripts --no-fund --no-audit --omit=dev
(cd "$target" && node brand.ts)
# Only bin/pacli is launched. The runtime index cannot describe links, and nothing reads maps or
# type declarations at run time.
find "$target/node_modules" -name .bin -type d -prune -exec rm -rf {} +
find "$target/node_modules" -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete
rm -rf "$target/node_modules/@types"
test -z "$(find "$target" -type l -print -quit)"
home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT
test "$(PACLI_HOME="$home" "$target/bin/pacli" --version)" = "$(node -p 'require(process.argv[1]).version' "$target/package.json")"
# Read through the end of a multibyte help page. An early grep -q can hide
# truncated output from a process that exits before its pipe drains.
help="$(PACLI_HOME="$home" PAC_APP_LANG=ja "$target/bin/pacli" --help)"
grep -q '^pacli ' <<< "$help"
grep -Eq '^  ls +- ' <<< "$help"
PACLI_HOME="$home" PAC_APP_LANG=ja "$target/bin/pacli" install --help | grep 'pacli install ./local/path' >/dev/null
PACLI_HOME="$home" PAC_APP_LANG=ja "$target/bin/pacli" update --help | grep -- '-na, --no-approve' >/dev/null
