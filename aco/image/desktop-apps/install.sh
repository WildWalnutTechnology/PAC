#!/bin/bash
# Run as root from a trusted staging directory, never from a user's home.
set -euo pipefail
[[ $EUID == 0 ]]
umask 022
cd "$(dirname "$0")"
root=/opt/pac/desktop-apps
menu=/usr/local/share/applications
install -d -o root -g root -m 0755 "$root" "$menu" /usr/local/bin
install -o root -g root -m 0644 portable.py ffmpeg.svg "$root/"
install -o root -g root -m 0755 manager.py settings.py "$root/"
install -d -o root -g root -m 0755 "$root/wallpapers"
install -o root -g root -m 0644 wallpapers/*.jpg "$root/wallpapers/"
test -s "$root/wallpapers/starry.jpg"
test -s "$root/wallpapers/tide-dark.jpg"
test -s "$root/wallpapers/tide-light.jpg"
# ACO 0.5.35 starts pcmanfm by name. Leave the distribution binary untouched.
[[ ! -e /usr/local/bin/pcmanfm && ! -L /usr/local/bin/pcmanfm ]]
install -o root -g root -m 0755 desktop.py /usr/local/bin/pcmanfm
install -o root -g root -m 0644 pac-software.desktop "$menu/"
if [[ ! -e /usr/local/bin/pac-software && ! -L /usr/local/bin/pac-software ]]; then
  ln -s "$root/settings.py" /usr/local/bin/pac-software
fi
[[ $(readlink /usr/local/bin/pac-software) == "$root/settings.py" ]]
"$root/manager.py" bake
desktop-file-validate "$menu/pac-software.desktop"

# Only allow exact command lines from the fixed root-owned catalog. Neither
# the privileged bake command nor a shell or package manager is delegated.
rules=$(mktemp /etc/sudoers.d/.pac-desktop-apps.XXXXXXXX)
trap 'rm -f "$rules"' EXIT
"$root/manager.py" list | /usr/bin/python3 -I -c '
import json, re, sys
for item in json.load(sys.stdin):
    key = item["id"]
    if not re.fullmatch("[a-z0-9]+", key):
        raise ValueError(key)
    if not item["required"]:
        for action in ("install", "remove"):
            print(f"pac ALL=(root) NOPASSWD: /opt/pac/desktop-apps/manager.py {action} {key}")
' > "$rules"
test -s "$rules"
chmod 0440 "$rules"
visudo -cf "$rules"
mv -f "$rules" /etc/sudoers.d/83-pac-desktop-apps
runuser -u pac -- env HOME=/home/pac /usr/local/bin/pac-software --sync
