#!/usr/bin/env bash
# Run as pac for both image baking and live updates. Only an ACO release with a
# verified manifest may supply a component. No enrollment or inference on bake.
set -euo pipefail
umask 077
dir="$(cd "$(dirname "$0")" && pwd)"
cd "$dir"
uv="${PAC_UV:-$HOME/.local/bin/uv}"
test -x "$uv"
sha() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
stamp="$(sha SHA256SUMS | cut -d' ' -f1)"
[[ "$stamp" =~ ^[a-f0-9]{64}$ && "$stamp" = "${1:-$stamp}" ]]
sha -c SHA256SUMS
root="$HOME/.local/share/aco-components/everos"
candidate="$root/$stamp"
mkdir -p "$root"
if command -v flock >/dev/null; then
  exec 9>"$root/.install.lock"
  flock -w 90 9
fi
current="$(readlink "$root/current" || true)"
previous="$(readlink "$root/previous" || true)"
if [[ "$current" != "$stamp" && "$current" =~ ^[0-9a-f]{64}$ ]]; then previous="$current"; fi
if [ ! -x "$candidate/.venv/bin/python" ] || [ "$(cat "$candidate/.pac-ready" 2>/dev/null || true)" != "$stamp" ]; then
  if [ -L "$candidate" ]; then echo 'Unsafe EverOS destination' >&2; exit 1; fi
  mkdir -p "$candidate"
  "$uv" venv --clear --python 3.12 "$candidate/.venv"
  python="$candidate/.venv/bin/python"
  "$uv" pip install --python "$python" --require-hashes --no-deps -r requirements.lock
  wheels=(everos-*.whl)
  [ "${#wheels[@]}" -eq 1 ] && [ -f "${wheels[0]}" ] || exit 1
  grep -Fq "  ${wheels[0]}" SHA256SUMS || exit 1
  "$uv" pip install --python "$python" --no-deps "${wheels[0]}"
  "$uv" pip check --python "$python"
  cp bridge.py upstream.lock.json "$candidate/"
  "$python" -I "$candidate/bridge.py" --check
  printf '%s\n' "$stamp" > "$candidate/.pac-ready.new"
  mv -f "$candidate/.pac-ready.new" "$candidate/.pac-ready"
fi
# os.replace replaces the link itself even when it points to a directory.
"$candidate/.venv/bin/python" -I -c '
import os, sys
root, stamp, previous = sys.argv[1:]
os.chdir(root)
def point(link, name):
    tmp = "." + link + "-" + str(os.getpid())
    os.symlink(name, tmp)
    os.replace(tmp, link)
if previous and previous != stamp and len(previous) == 64 and all(c in "0123456789abcdef" for c in previous):
    point("previous", previous)
point("current", stamp)
' "$root" "$stamp" "$previous"
for generation in "$root"/*; do
  name="${generation##*/}"
  [[ "$name" =~ ^[0-9a-f]{64}$ ]] || continue
  [ "$name" != "$stamp" ] && [ "$name" != "$previous" ] || continue
  [ ! -L "$generation" ] && [ "$(cat "$generation/.pac-ready" 2>/dev/null || true)" = "$name" ] || continue
  rm -rf -- "$generation"
done
