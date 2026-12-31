#!/bin/bash
# Write the bootstrap-owned files ACO Updater keeps current into <dir>/pac-system/, taken verbatim
# from the heredocs in aco/image/bootstrap.sh:
# The release carries aco-updater, pac-connection, pac-network, pac-web, and the systemd units.
# aco/release/build-runtime-release.sh puts them in every ACO archive; the updater installs them
# from the runtime it runs (self-update). --check compares a staged runtime without writing to it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if [[ ${1:-} == --check ]]; then
  expected="${2:?usage: system-files.sh --check <runtime-dir>}/pac-system"
  out=$(mktemp -d)
  trap 'rm -rf -- "$out"' EXIT
else
  out="${1:?usage: system-files.sh <dir>}/pac-system"
fi
mkdir -p "$out/bin" "$out/systemd"
extract() {
  awk -v tag="$1" '
    !on && $0 ~ ("<<'\''" tag "'\''$") { on = 1; next }
    on && $0 == tag { on = 0; found = 1; exit }
    on { print }
    END { if (!found) exit 1 }
  ' "$here/bootstrap.sh" > "$2" || { echo "heredoc $1 not found in bootstrap.sh" >&2; exit 1; }
  [ -s "$2" ] || { echo "heredoc $1 is empty" >&2; exit 1; }
}
extract AGENT "$out/bin/aco-updater"
install -m 755 "$here/../tools/data_snapshot.py" "$out/bin/aco-data-snapshot"
# Already deployed updaters only recognize this release member. They execute it once to hand off.
cp "$out/bin/aco-updater" "$out/bin/pac-agent"
extract PAC_STORAGE "$out/bin/pac-storage-inventory"
extract PACCONN "$out/bin/pac-connection"
extract PACNET "$out/bin/pac-network"
extract PACWEB "$out/bin/pac-web"
extract PACUNIT_AGENT_SERVICE "$out/systemd/pac-agent.service"
extract PACUNIT_AGENT_TIMER "$out/systemd/pac-agent.timer"
extract PACUNIT_CONNECTION_WATCH "$out/systemd/pac-connection-watch.service"
extract PACUNIT_RELAY_CLOUD "$out/systemd/pac-relay-cloud.service"
extract PACUNIT_NETWORK "$out/systemd/pac-network.service"
extract PACUNIT_WEB "$out/systemd/pac-web.service"
extract PACUNIT_NODE_SERVICE "$out/systemd/pac-node-cloud.service"
# The apt packages bootstrap.sh installs, one per line ("a|b|c" for the alternates);
# the updater installs the ones a computer lacks (ensure_system_packages).
(
  eval "$(sed -n '/^APT_PACKAGES="/,/"$/p; /^APT_ALT_PACKAGES="/,/"$/p' "$here/bootstrap.sh")"
  [ -n "${APT_PACKAGES:-}" ] || { echo "APT_PACKAGES not found in bootstrap.sh" >&2; exit 1; }
  printf '# apt packages ACO expects (aco/image/bootstrap.sh)\n'
  for name in $APT_PACKAGES; do printf '%s\n' "$name"; done
  for pair in ${APT_ALT_PACKAGES:-}; do printf '%s\n' "${pair//:/|}"; done
) > "$out/packages.txt"
chmod 755 "$out/bin/pac-storage-inventory" "$out/bin/aco-updater" "$out/bin/pac-agent" "$out/bin/pac-connection" "$out/bin/pac-network" "$out/bin/pac-web"
install -m 755 "$here/aco-desktop-route" "$out/bin/aco-desktop-route"
install -m 755 "$here/../tools/desktop-ip.py" "$out/bin/aco-desktop-ip"
cp "$here/pac-desktop-route.service" "$here/pac-desktop-route.path" "$out/systemd/"
chmod 644 "$out/systemd/"*
# The Agent computer's app catalog. The updater installs it only where the image has the manager.
mkdir -p "$out/desktop-apps"
install -m 644 "$here/desktop-apps/portable.py" "$out/desktop-apps/"
install -m 755 "$here/desktop-apps/manager.py" "$here/desktop-apps/settings.py" "$out/desktop-apps/"

bash "$here/../tools/portability/install.sh" --stage "$out/portability"
if [[ $1 == --check ]]; then
  status=0
  for file in "$out"/bin/* "$out"/systemd/* "$out"/portability/* "$out"/desktop-apps/* "$out/packages.txt"; do
    name=${file#"$out/"}
    if ! cmp -s "$file" "$expected/$name"; then
      echo "Missing or mismatched ACO runtime file: pac-system/$name" >&2
      status=1
    fi
  done
  exit "$status"
fi

bash "$here/opentv-router/install.sh" --stage "$out/opentv-router"
bash "$here/design-agents/install.sh" --stage "$out/design-agents"

# The ACO runtime archive targets Linux x86_64.
asset=mihomo-linux-amd64-compatible-v1.19.34.gz
archive="$(mktemp "$out/.mihomo.XXXXXX")"
trap 'rm -f "$archive"' EXIT
curl --fail --location --retry 5 --retry-all-errors --silent --show-error \
  "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/$asset" -o "$archive"
digest="$(shasum -a 256 "$archive" | cut -d ' ' -f1)"
[ "$digest" = 2763f5b414527f7baf6dc57e3f82f3ab561eedf34bfd7c2f2cde1f7e592efe06 ] || {
  echo "mihomo archive checksum mismatch" >&2
  exit 1
}
gzip -dc "$archive" > "$out/bin/mihomo"
chmod 755 "$out/bin/mihomo"
cp "$here/aco-egress.service" "$out/systemd/"
install -m 755 "$here/aco-egress-ctl" "$out/bin/aco-egress-ctl"
cp "$here/aco-egress.example.yaml" "$out/"
