#!/bin/bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
unit=pac-opentv-router.service
if [[ ${1:-} == --stage ]]; then
  mkdir -p "$2"
  install -m 644 "$src"/{host.mjs,agents.mjs,install.sh} "$src/$unit" "$2/"
  exit 0
fi
test "$(id -un)" = pac
cd "$src/.."
dir="$HOME/.local/share/pac-opentv-router"
units="$HOME/.config/systemd/user"
files=(opentv-router/{host,agents}.mjs design-agents/{account.mjs,harness.mjs,installation.mjs,models.mjs,providers.mjs,watch.mjs,restrict.py,cli_auth.py})
changed=0
for file in "${files[@]}"; do
  cmp -s "$file" "$dir/$file" || changed=1
done
cmp -s "opentv-router/$unit" "$units/$unit" || changed=1
if (( changed )); then
  for file in "${files[@]}"; do
    test -s "$file"
    if [[ $file == *.mjs ]]; then /opt/pac/node/bin/node --check "$file"; fi
  done
  mkdir -p "$dir/opentv-router" "$dir/design-agents" "$units"
  for file in "${files[@]}"; do install -m 600 "$file" "$dir/$file"; done
  install -m 600 "opentv-router/$unit" "$units/"
  systemctl --user daemon-reload
fi
systemctl --user is-enabled --quiet "$unit" || systemctl --user enable "$unit"
if (( changed )); then
  systemctl --user restart "$unit"
else
  systemctl --user is-active --quiet "$unit" || systemctl --user start "$unit"
fi
