#!/bin/bash
# The runtime archive, QCOW2 and test computer all ship this same file set.
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
unit=pac-design-agents.service
files=(account.mjs cli.mjs files.mjs harness.mjs installation.mjs host.mjs link.mjs models.mjs locale.mjs library.mjs library.json controls.json translations.json picker.mjs providers.mjs watch.mjs media.mjs router.mjs adapter.mjs assets.mjs restrict.py cli_auth.py)
if [[ -f "$src/pac-logo.json" ]]; then
  files+=(pac-logo.json)
else
  files+=(../../../shared/pac-artwork/pac-logo.json)
fi
if [[ ${1:-} == --stage ]]; then
  mkdir -p "$2"
  install -m 644 "${files[@]/#/$src/}" "$src/install.sh" "$src/$unit" "$2/"
  exit 0
fi

cd "$src"
check_files() {
  for file in "${files[@]}"; do
    test -s "$file"
    if [[ $file == *.mjs ]]; then /opt/pac/node/bin/node --check "$file"; fi
  done
  test -s "$unit"
}
if [[ ${1:-} == --check ]]; then check_files; exit 0; fi

test "$(id -un)" = pac
dir="$HOME/.local/share/pac-design-agents"
units="$HOME/.config/systemd/user"
changed=0
for file in "${files[@]}"; do
  cmp -s "$file" "$dir/${file##*/}" || changed=1
done
cmp -s "$unit" "$units/$unit" || changed=1
# ACO calls this on every heartbeat. Preserve live CLI and image requests.
if (( changed )); then
  check_files
  mkdir -p "$dir" "$units"
  install -m 600 "${files[@]}" "$dir/"
  install -m 600 "$unit" "$units/"
  systemctl --user daemon-reload
fi
systemctl --user is-enabled --quiet "$unit" || systemctl --user enable "$unit"
if (( changed )); then
  systemctl --user restart "$unit"
else
  systemctl --user is-active --quiet "$unit" || systemctl --user start "$unit"
fi
