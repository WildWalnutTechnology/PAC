#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive
# The slim base excludes translation catalogs even when an app installs its language pack.
echo 'path-include /usr/share/locale/*' >/etc/dpkg/dpkg.cfg.d/zz-pac-locales
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates dbus-x11 xpra libjs-jquery xvfb xauth x11-xkb-utils openbox nginx-light \
  wmctrl xsel xdotool libnss-wrapper python3-aiohttp python3-pil python3-lz4 python3-dbus locales fonts-wqy-microhei \
  "$@"
for locale in en_US de_DE es_ES fr_FR ja_JP ko_KR pl_PL pt_BR ru_RU sv_SE zh_CN; do
  sed -i "s/^# $locale.UTF-8 UTF-8/$locale.UTF-8 UTF-8/" /etc/locale.gen
done
locale-gen
mkdir -p /config /run/user /tmp/.X11-unix
chmod 1777 /tmp/.X11-unix
rm -rf /var/lib/apt/lists/*
ln -s /opt/pac-window/launch.js /opt/pac-window/window.css /usr/share/xpra/www/
sed -i '/<\/head>/i\<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, interactive-widget=resizes-content"><link rel="stylesheet" href="window.css"><script src="launch.js"></script>' /usr/share/xpra/www/index.html
useradd --uid 1000 --home-dir /config --no-create-home pac
chown pac:pac /config
