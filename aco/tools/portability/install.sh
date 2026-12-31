#!/bin/bash
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
unit=aco-portability.service
if [[ ${1:-} == --stage ]]; then
  mkdir -p "$2"
  for file in "$src"/*.mjs; do
    [[ $file == *.test.mjs ]] || install -m 644 "$file" "$2/"
  done
  install -m 644 "$src"/{install.sh,aco-portability.service,hold.conf} "$2/"
  install -m 644 "$src/../data_snapshot.py" "$2/data_snapshot.py"
  exit 0
fi
test "$(id -un)" = pac
test -r /etc/pac/runtime.env
state="$HOME/.local/state/aco-portability"
dir="$HOME/.local/share/aco-portability"
units="$HOME/.config/systemd/user"
umask 077
mkdir -p "$state" "$dir" "$units/t3code.service.d"
if [[ -e "$state/active" || -e "$state/hold" ]]; then
  systemctl --user is-active --quiet "$unit" || systemctl --user start "$unit"
  exit 0
fi
changed=0
update() {
  if ! cmp -s "$1" "$2"; then
    install -m 600 "$1" "$2.new"
    mv -f "$2.new" "$2"
    changed=1
  fi
}
for file in "$src"/*.mjs; do /opt/pac/node/bin/node --check "$file"; done
for file in "$src"/*.mjs "$src/data_snapshot.py"; do update "$file" "$dir/${file##*/}"; done
update "$src/$unit" "$units/$unit"
update "$src/hold.conf" "$units/t3code.service.d/aco-portability.conf"
if (( changed )); then systemctl --user daemon-reload; fi
systemctl --user is-enabled --quiet "$unit" || systemctl --user enable "$unit"
if (( changed )); then
  systemctl --user restart "$unit"
else
  systemctl --user is-active --quiet "$unit" || systemctl --user start "$unit"
fi
