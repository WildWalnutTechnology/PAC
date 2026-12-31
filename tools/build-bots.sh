#!/usr/bin/env bash
# Optional local build for the PAC BOT service and its UI.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(id -u) == 0 || $(uname -s)/$(uname -m) != Linux/x86_64 ]]; then
  echo 'Build PAC BOT as the regular ACO user on x86_64 Linux.' >&2
  exit 1
fi
for tool in git node npm corepack tar /usr/bin/bwrap; do
  command -v "$tool" >/dev/null || { echo "Missing prerequisite: $tool" >&2; exit 1; }
done
if ! /usr/bin/bwrap --die-with-parent --unshare-user --unshare-pid --cap-drop ALL \
  --ro-bind / / --dev /dev --proc /proc -- /bin/true; then
  echo 'PAC BOT requires working Bubblewrap user namespaces on this host.' >&2
  exit 1
fi

target="$PWD/.pac-build/openmausbot"
if [[ -e "$target" || -L "$target" ]]; then
  echo "Existing build at $target. Stop the service and move the old build aside first." >&2
  exit 1
fi
upstream=clients/openmausbot/upstream
expected="$(git rev-parse "HEAD:$upstream")"
if [[ ! -e "$upstream/.git" ]]; then
  git submodule update --init -- "$upstream"
fi
if [[ $(git -C "$upstream" rev-parse HEAD) != "$expected" || -n $(git -C "$upstream" status --porcelain) ]]; then
  echo "Expected a clean OpenMausBot submodule at $expected. Local edits were left in place." >&2
  exit 1
fi

unset PAC_OPENMAUSBOT_UI
mkdir -p "$PWD/.pac-build"
work="$(mktemp -d "$PWD/.pac-build/bots.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
bash aco/release/openmausbot/stage.sh "$work/openmausbot"
mv -nT -- "$work/openmausbot" "$target"
test ! -e "$work/openmausbot"
echo "Built PAC BOT in $target. Restart ACO when it is idle."
