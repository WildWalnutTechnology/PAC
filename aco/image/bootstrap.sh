#!/bin/bash
# PAC server bootstrap. Run as root by the provider's post-install mechanism.
# The control plane substitutes the @@TOKEN@@ placeholders before delivery.
#
# PAC_BOOTSTRAP_PHASE=bake runs only the provider-agnostic, secret-free steps
# (OS guard, packages, user, themes, Chrome, Harness CLIs) and records a
# fingerprint of the pinned-content block in /opt/pac/.baked, so a provider
# snapshot can be taken before the placeholders are substituted. The default
# phase "all" runs the full install and skips those steps when the baked
# fingerprint matches. The disk-only activate phase never installs packages or fetches a runtime.
set -euo pipefail

# The image's trusted local activator already has validated per-instance data.
if [ "${PAC_BOOTSTRAP_PHASE:-all}" != activate ]; then
  PAC_CONTROL_PLANE_URL=@@PAC_CONTROL_PLANE_URL@@
  PAC_SERVER_ID=@@PAC_SERVER_ID@@
  PAC_REGISTRATION_TOKEN=@@PAC_REGISTRATION_TOKEN@@
  PAC_SSH_PUBLIC_KEY=@@PAC_SSH_PUBLIC_KEY@@
  PAC_RUNTIME_VERSION=@@PAC_RUNTIME_VERSION@@
  PAC_SSH_ALLOW_FROM=@@PAC_SSH_ALLOW_FROM@@   # optional, single IPv4
fi

PAC_USER=pac
PAC_HOME=/home/pac
PAC_T3_HOME="$PAC_HOME/.t3"
PAC_RUNTIME_ROOT=/opt/pac/runtime
PAC_BIN=/opt/pac/bin
PAC_LOG=/var/log/pac-bootstrap.log
PAC_SKIP_SYSTEMD="${PAC_BOOTSTRAP_SKIP_SYSTEMD:-0}"
PAC_BOOTSTRAP_PHASE="${PAC_BOOTSTRAP_PHASE:-all}"

# Pinned content matching the runtime's own installers
# (app/apps/server/src/preview/PreviewBrowser.ts and desktopAppearance.ts).
APPEARANCE_VERSION="whitesur-2"
GTK_THEME="WhiteSur-Light-solid"
ICON_THEME="WhiteSur"
WHITESUR_GTK_COMMIT="d5782652d412137e26fb8ff55b55a5572e4c6995"
WHITESUR_GTK_SHA256="9d8be3dca76f7be36dfb6513aa2c301be1ff265a9c1c4c1006b5ed0f89df29f1"
WHITESUR_ICON_COMMIT="73d8040da51a9ed74e47c7366e7e9ff437601a5c"
WHITESUR_ICON_SHA256="96661649071d8a9664b40d42abea75286175234473106156e9a4b25f54e6cb0c"
UV_VERSION="0.13.9"
NODE_VERSION="22.23.5"
NODE_TAR_SHA256="cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8"

# Bake inputs beyond the pins: the apt lists feed the fingerprint below so a
# package change invalidates old snapshots. Bump PAC_BAKE_REVISION whenever any
# other bake step changes (OS guard, user setup, sshd hardening, apparmor,
# Harness CLI installs) for the same reason.
PAC_BAKE_REVISION=13
PNPM_VERSION="12.14.0"
GEMINI_VERSION="0.70.0"
JULES_VERSION="0.1.42"
JULES_SHA256="73cebd2c8f89b9bb24ef4dccb8cd7943ccb69e99b37de267c2f5793237a7d103"
# Keep the extra host tools out of the shared updater package list on existing machines.
DEBIAN_13_PACKAGES="rsync gcc libc6-dev openssh-server openssl sudo dbus-user-session libpam-systemd \
iproute2 iputils-ping procps less vim-tiny xauth x11-utils locales"
APT_PACKAGES="ca-certificates curl git jq python3 bubblewrap netcat-openbsd \
xvfb x11vnc tigervnc-standalone-server dbus dbus-x11 pcmanfm openbox picom tint2 plank \
xfwm4 nemo xfce4-terminal wmctrl xdotool xclip libx264-164 \
fonts-noto-cjk adwaita-icon-theme librsvg2-common fontconfig \
libnss3 libdbus-1-3 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
libxfixes3 libxrandr2 libxkbcommon0 libgbm1 libexpat1 libpango-1.0-0 libcairo2 libatomic1 \
unzip tar xz-utils zstd nftables util-linux"
# Alternates resolved by apt_pick below (names differ between Debian 12, Debian 13
# and Ubuntu); each entry lists the candidates in order, separated by ":".
APT_ALT_PACKAGES="libglib2.0-0t64:libglib2.0-0 \
libatk1.0-0t64:libatk1.0-0 \
libatk-bridge2.0-0t64:libatk-bridge2.0-0 \
libatspi2.0-0t64:libatspi2.0-0 \
libasound2t64:libasound2 \
libcups2t64:libcups2 \
libswscale8:libswscale7:libswscale6 \
libavutil59:libavutil58:libavutil57"

exec > >(tee -a "$PAC_LOG") 2>&1 || true
log() { printf '[pac-bootstrap %s] %s\n' "$(date -u +%FT%TZ)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

# --- Release signatures ------------------------------------------------------------
# Every ACO release manifest is signed with an Ed25519 release key (aco/release/release-signing.sh,
# the format pac-node releases use): manifest.sig next to manifest.json is the base64 signature of
# its exact bytes. ACO_RELEASE_KEYS lists the trusted public keys (base64, space separated); the
# same line appears twice in this file (bootstrap and ACO Updater) and the release build refuses
# to sign with a key that is not in it. docs/release-distribution.md says how to set it up.
#   transition (default): a valid signature is required only when the release has one; an unsigned
#                         release is installed with a warning
#   strict:               an unsigned release is refused too
# Either way a signature that does not match any key is refused. PAC_ACO_SIGNATURES=strict in
# /etc/pac/agent.env switches one computer to strict; the default changes here once every release
# in use is signed.
ACO_RELEASE_KEYS="sKdGIvQTrvB7ZnGHJBz4uhahc6G/WIj3deSKbBR/+Sw="
ACO_SIGNATURES="${PAC_ACO_SIGNATURES:-transition}"
# Only an explicit 404 denotes a release published without a signature. Never
# resume this small file, follow a redirect, or use a partial response.
fetch_manifest_signature() {
  local code
  rm -f "$2" || return 1
  code="$(curl -sS --connect-timeout 10 --max-time 30 --max-filesize 4096 -o "$2" -w '%{http_code}' "$1")" || return 1
  case "$code" in
    200) [ -f "$2" ] ;;
    404) rm -f "$2" ;;
    *) return 1 ;;
  esac
}
# manifest_signature_ok <manifest> <signature file, may be missing> <version>: 0 to install.
manifest_signature_ok() {
  local manifest="$1" sig="$2" version="$3" key dir status=1
  [ "$ACO_SIGNATURES" = strict ] || ACO_SIGNATURES=transition
  if [ ! -e "$sig" ]; then
    if [ "$ACO_SIGNATURES" = strict ]; then log "refusing ACO $version: its manifest is not signed (strict mode)"; return 1; fi
    log "warning: ACO $version has no manifest signature; installing it (transition mode)"
    return 0
  fi
  # A 64-byte Ed25519 signature has 86 base64 digits and two padding bytes.
  if ! LC_ALL=C tr -d '[:space:]' < "$sig" | LC_ALL=C grep -aEx '[A-Za-z0-9+/]{85}[AQgw]==' >/dev/null; then
    log "refusing ACO $version: malformed manifest signature"
    return 1
  fi
  if [ -z "$ACO_RELEASE_KEYS" ] || ! command -v openssl >/dev/null 2>&1; then
    if [ "$ACO_SIGNATURES" = strict ]; then log "refusing ACO $version: no release key or openssl to check its signature"; return 1; fi
    log "warning: cannot check the signature of ACO $version (no release key or openssl); installing it (transition mode)"
    return 0
  fi
  dir="$(mktemp -d)"
  if tr -d '[:space:]' < "$sig" | openssl base64 -d -A > "$dir/sig" 2>/dev/null && [ "$(wc -c < "$dir/sig" | tr -d ' ')" = 64 ]; then
    for key in $ACO_RELEASE_KEYS; do
      printf '%s' "$key" | openssl base64 -d -A > "$dir/key" 2>/dev/null || continue
      [ "$(wc -c < "$dir/key" | tr -d ' ')" = 32 ] || continue
      { printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'; cat "$dir/key"; } > "$dir/key.der"
      if openssl pkeyutl -verify -pubin -inkey "$dir/key.der" -keyform DER -rawin -in "$manifest" -sigfile "$dir/sig" >/dev/null 2>&1; then
        status=0
        break
      fi
    done
  fi
  rm -rf "$dir"
  [ "$status" = 0 ] || log "refusing ACO $version: its manifest signature does not match any release key"
  return "$status"
}

[ "$(id -u)" = "0" ] || die "must run as root"

# --- OS guard ---------------------------------------------------------------
[ "$(uname -s)" = "Linux" ] || die "unsupported OS $(uname -s)"
[ "$(uname -m)" = "x86_64" ] || die "unsupported architecture $(uname -m)"
# An ACO system names itself in os-release. aco_brand keeps the base system's own copy beside it.
os_release=/usr/lib/os-release.debian
[ -f "$os_release" ] || os_release=/etc/os-release
# shellcheck source=/dev/null
. "$os_release" 2>/dev/null || die "cannot identify OS (missing $os_release)"
case "${ID:-}:${VERSION_ID:-}" in
  debian:12 | debian:13 | ubuntu:22.04 | ubuntu:24.04) ;;
  *) die "unsupported OS ${ID:-unknown} ${VERSION_ID:-unknown} (need Debian 12/13 or Ubuntu 22.04/24.04)" ;;
esac
log "OS ${ID} ${VERSION_ID} ok"

case "$PAC_BOOTSTRAP_PHASE" in
  bake | activate | all) ;;
  *) die "PAC_BOOTSTRAP_PHASE must be 'bake', 'activate' or 'all'" ;;
esac

# Fingerprint of the pinned-content block above (versions, apt lists, and
# PAC_BAKE_REVISION). Written to /opt/pac/.baked so firstboot on a provider
# snapshot can skip the bake steps entirely; a stale or absent fingerprint
# re-runs them (each is also idempotent on its own).
pins_fingerprint() {
  printf '%s\n' \
    "$PAC_BAKE_REVISION" \
    "$APPEARANCE_VERSION" "$GTK_THEME" "$ICON_THEME" \
    "$WHITESUR_GTK_COMMIT" "$WHITESUR_GTK_SHA256" \
    "$WHITESUR_ICON_COMMIT" "$WHITESUR_ICON_SHA256" \
    "$APT_PACKAGES" "$APT_ALT_PACKAGES" \
    "$DEBIAN_13_PACKAGES" "$PNPM_VERSION" "$GEMINI_VERSION" "$JULES_VERSION" "$JULES_SHA256" \
    "$UV_VERSION" "$NODE_VERSION" "$NODE_TAR_SHA256" \
    | sha256sum | awk '{print $1}'
}
PAC_BAKED_FILE=/opt/pac/.baked
PAC_BAKED=0
if [ -f "$PAC_BAKED_FILE" ] && [ "$(cat "$PAC_BAKED_FILE")" = "$(pins_fingerprint)" ]; then
  PAC_BAKED=1
fi

# Instance-specific parameters come from control-plane substitution; bake mode
# must not require them.
if [ "$PAC_BOOTSTRAP_PHASE" = activate ] && [ "$PAC_BAKED" != 1 ]; then
  die "QCOW2 bake fingerprint mismatch; refusing to provision from packages"
fi
if [ "$PAC_BOOTSTRAP_PHASE" != bake ]; then
  for var in PAC_CONTROL_PLANE_URL PAC_SERVER_ID PAC_REGISTRATION_TOKEN PAC_SSH_PUBLIC_KEY PAC_RUNTIME_VERSION; do
    [ -n "${!var:-}" ] || die "missing required parameter $var"
  done
  PAC_CONTROL_PLANE_URL="${PAC_CONTROL_PLANE_URL%/}"
  # Some cloud platforms boot custom images with a 1970 RTC before NTP syncs,
  # which breaks TLS verification on the first HTTPS call.
  if [ "$PAC_SKIP_SYSTEMD" != "1" ] && [ "$(date -u +%Y)" -lt 2025 ]; then
    systemctl start systemd-timesyncd >/dev/null 2>&1 || true
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
      [ "$(date -u +%Y)" -ge 2025 ] && break
      sleep 2
    done
    if [ "$(date -u +%Y)" -lt 2025 ] && command -v curl >/dev/null 2>&1; then
      http_date="$(curl -fsSI --max-time 10 http://archive.ubuntu.com/ubuntu/ 2>/dev/null | awk -F': ' 'tolower($1)=="date"{print $2; exit}' | tr -d '\r' || true)"
      [ -n "$http_date" ] && date -u -s "$http_date" >/dev/null 2>&1 || true
    fi
    log "clock synced to $(date -u +%FT%TZ)"
  fi
fi

as_pac() { runuser -u "$PAC_USER" -- "$@"; }

# >>> ACO system profile (aco/image/test/system-profile.sh runs this block on its own)
# Debian 13 only: Ubuntu's terms do not allow handing out a renamed Ubuntu.
# What hostnamectl and the shell prompt show. The firmware's own tables cannot be changed from here.
aco_identity() {
  local old
  old="$(cat /etc/hostname 2>/dev/null || true)"
  # Written in place, not renamed: containers mount these files.
  printf 'PAC\n' > /etc/hostname || return 1
  if ! grep -qE '^127\.0\.1\.1[[:space:]]+PAC([[:space:]]|$)' /etc/hosts 2>/dev/null; then
    # The old name keeps resolving for anything that saved it.
    { grep -vE '^127\.0\.1\.1[[:space:]]' /etc/hosts 2>/dev/null || true
      printf '127.0.1.1 PAC%s\n' "${old:+ $old}"; } > /etc/hosts.aco || return 1
    cat /etc/hosts.aco > /etc/hosts && rm -f /etc/hosts.aco || return 1
  fi
  if [ -d /etc/cloud ]; then
    # cloud-init would put the provider's name back on every boot.
    mkdir -p /etc/cloud/cloud.cfg.d
    printf 'preserve_hostname: true\nmanage_etc_hosts: false\n' > /etc/cloud/cloud.cfg.d/99-aco-hostname.cfg
    # A provider's user-data can still have /etc/hosts rebuilt, from this template.
    if [ -f /etc/cloud/templates/hosts.debian.tmpl ]; then
      sed -i 's/^127\.0\.1\.1 {{fqdn}}/127.0.1.1 PAC {{fqdn}}/' /etc/cloud/templates/hosts.debian.tmpl || return 1
    fi
  fi
  { grep -vE '^(CHASSIS|ICON_NAME|HARDWARE_VENDOR|HARDWARE_MODEL)=' /etc/machine-info 2>/dev/null || true
    printf 'CHASSIS=PAC\nICON_NAME=computer\nHARDWARE_VENDOR="Personal Agent Computer"\nHARDWARE_MODEL="Personal Agent Computer"\n'
  } > /etc/machine-info.aco && mv -f /etc/machine-info.aco /etc/machine-info || return 1
  chmod 644 /etc/machine-info
}
aco_brand() {
  local base=/usr/lib/os-release version="${PAC_RUNTIME_VERSION:-}"
  # The system's version is its ACO release. An image being built only knows it from this file.
  [[ "$version" =~ ^[0-9]+([.][0-9]+)*$ ]] || version="$(cat /etc/pac/image-version 2>/dev/null || true)"
  # The diversion keeps the ACO copy when Debian updates base-files.
  if [ "$(dpkg-divert --truename "$base")" = "$base" ]; then
    # Copied, not renamed: base-files is essential, so the file must never be missing.
    cp -p "$base" "$base.debian" || return 1
    dpkg-divert --local --divert "$base.debian" --no-rename --add "$base" >/dev/null || return 1
  fi
  # Nothing here names Debian. Our own scripts recognise the base system by $base.debian.
  {
    printf 'PRETTY_NAME="ACO (AgentCloudOS)%s"\nNAME="ACO"\nID=aco\nID_LIKE=agentcloudos\nIMAGE_ID=aco\n' "${version:+ $version}"
    # ACO Updater keeps these current after every upgrade or rollback (sync_os_version).
    [ -z "$version" ] || printf 'VERSION="%s"\nVERSION_ID="%s"\nIMAGE_VERSION="%s"\n' "$version" "$version" "$version"
    printf 'HOME_URL="https://www.pac.computer/"\n'
  } > "$base.new" || return 1
  chmod 644 "$base.new" && mv -f "$base.new" "$base" || return 1
  # Automatic security updates take the release name from os-release, and would silently match
  # nothing without it. Name the base release outright.
  mkdir -p /etc/apt/apt.conf.d
  cat > /etc/apt/apt.conf.d/52-aco-security-updates <<'EOF'
#clear Unattended-Upgrade::Origins-Pattern;
Unattended-Upgrade::Origins-Pattern {
  "origin=Debian,codename=trixie,label=Debian";
  "origin=Debian,codename=trixie,label=Debian-Security";
  "origin=Debian,codename=trixie-security,label=Debian-Security";
};
EOF
  aco_identity || return 1
  # The console reads the name and version from os-release.
  printf '\\S{PRETTY_NAME} \\n \\l\n\n' > /etc/issue
  printf 'ACO (AgentCloudOS)\n' > /etc/issue.net
  printf 'ACO (AgentCloudOS)%s\n' "${version:+ $version}" > /etc/motd
  # The kernel line that Debian prints before the motd names Debian.
  if [ -f /etc/update-motd.d/10-uname ]; then chmod -x /etc/update-motd.d/10-uname; fi
  if [ -d /etc/default/grub.d ]; then
    # Menu name only. grub-install and the EFI packages also read GRUB_DISTRIBUTOR, as the boot
    # directory name, and Debian's signed loader looks for its settings in EFI/debian. Debian's own
    # defaults take the name from os-release, so both have to be set here.
    printf 'if [ -n "${grub_mkconfig_dir:-}" ]; then GRUB_DISTRIBUTOR="ACO"; else GRUB_DISTRIBUTOR="Debian"; fi\n' \
      > /etc/default/grub.d/90-aco.cfg
  fi
  if [ -d /etc/ssh/sshd_config.d ]; then printf 'DebianBanner no\n' > /etc/ssh/sshd_config.d/11-aco.conf; fi
}
aco_tune() {
  local unit
  mkdir -p /etc/sysctl.d /etc/modules-load.d
  printf 'tcp_bbr\nsch_fq\n' > /etc/modules-load.d/aco.conf
  # "-" skips a setting the running kernel does not have.
  cat > /etc/sysctl.d/90-aco.conf <<'EOF'
# Network: steadier throughput on long or lossy routes, and faster recovery after a pause.
-net.core.default_qdisc = fq
-net.ipv4.tcp_congestion_control = bbr
-net.ipv4.tcp_slow_start_after_idle = 0
-net.ipv4.tcp_mtu_probing = 1
# UDP buffers for the private network (WireGuard, QUIC).
-net.core.rmem_max = 7500000
-net.core.wmem_max = 7500000
# Memory: swap goes to compressed memory (zram) first, one page at a time.
-vm.swappiness = 100
-vm.page-cluster = 0
# Write to disk in small batches instead of long stalls.
-vm.dirty_background_bytes = 67108864
-vm.dirty_bytes = 268435456
# Editors, builds and agents watch many files.
-fs.inotify.max_user_watches = 1048576
-fs.inotify.max_user_instances = 1024
EOF
  # These services outrank app containers, their siblings in system.slice. Against user.slice
  # (agents, the ACO server, logged-in SSH sessions) the two slices still split a busy CPU evenly.
  # MemoryMin keeps them out of swap; it only holds up to what system.slice is granted, and
  # MemoryLow made no difference on Debian's kernel.
  # sshd protects its own listener and starts each session with the score it was given, so a score
  # here would shield whatever a user runs over SSH from the OOM killer.
  local oom
  for unit in ssh pac-node-cloud pac-relay-cloud pac-connection-watch; do
    oom="OOMScoreAdjust=-900\n"
    [ "$unit" != ssh ] || oom=""
    mkdir -p "/etc/systemd/system/$unit.service.d"
    printf "[Service]\nCPUWeight=1000\nIOWeight=1000\nMemoryMin=64M\n$oom" \
      > "/etc/systemd/system/$unit.service.d/50-aco-priority.conf"
  done
  mkdir -p /etc/systemd/system/system.slice.d
  printf '[Slice]\nMemoryMin=256M\n' > /etc/systemd/system/system.slice.d/50-aco-priority.conf
}
# Packages a cloud computer without a screen, printer or radio never uses. The whole step is
# skipped when it would take anything else along.
ACO_UNUSED_PACKAGES="avahi-daemon bluez bsd-mailx cups-daemon debian-faq doc-debian exim4-base exim4-config \
exim4-daemon-light installation-report laptop-detect modemmanager popularity-contest \
python3-reportbug reportbug tasksel tasksel-data wpasupplicant"
aco_trim() {
  local name plan extra present=()
  for name in $ACO_UNUSED_PACKAGES; do
    if [ "$(dpkg-query -W -f='${db:Status-Status}' "$name" 2>/dev/null)" = installed ]; then present+=("$name"); fi
  done
  [ "${#present[@]}" -gt 0 ] || return 0
  plan="$(apt-get -s purge "${present[@]}")" || return 1
  extra="$(awk '$1 == "Purg" || $1 == "Remv" || $1 == "Inst" {print $2}' <<<"$plan" \
    | grep -Fxv -f <(printf '%s\n' "${present[@]}") || true)"
  if [ -n "$extra" ]; then log "unused packages kept; removal would also change: ${extra//$'\n'/ }"; return 0; fi
  DEBIAN_FRONTEND=noninteractive apt-get purge -y "${present[@]}" || return 1
  log "removed unused packages: ${present[*]}"
}
# <<< ACO system profile

# --- Bake steps: provider-agnostic and secret-free ---------------------------
if [ "$PAC_BAKED" != "1" ]; then
  # --- User -------------------------------------------------------------------
  if ! id "$PAC_USER" >/dev/null 2>&1; then
    # App images keep /data and /config owned by 1000:1000 and run as this user, so another number
    # leaves apps unable to write. Stock cloud images give 1000 to their own unused login.
    stock_user="$(getent passwd 1000 | cut -d: -f1)" || stock_user=""
    case "$stock_user" in
      debian | ubuntu)
        if ! pgrep -u 1000 >/dev/null; then
          spare=1001
          while getent passwd "$spare" >/dev/null || getent group "$spare" >/dev/null; do spare=$((spare + 1)); done
          groupmod -g "$spare" "$stock_user" && usermod -u "$spare" -g "$spare" "$stock_user" \
            || die "could not free user id 1000"
          log "moved the stock user $stock_user to id $spare"
        fi
        ;;
    esac
    if getent passwd 1000 >/dev/null || getent group 1000 >/dev/null; then
      log "WARN: user id 1000 is taken; some apps will not be able to write their data"
      useradd --create-home --shell /bin/bash "$PAC_USER"
    else
      useradd --create-home --shell /bin/bash --user-group --uid 1000 "$PAC_USER"
    fi
  fi
  if [[ ! -f /etc/pac/pac-password.set ]]; then usermod -p '*' "$PAC_USER" || true; fi
  mkdir -p "$PAC_HOME/.ssh"
  chmod 700 "$PAC_HOME/.ssh"
  chown "$PAC_USER:$PAC_USER" "$PAC_HOME/.ssh"
  log "user $PAC_USER ready"

  # --- Packages ---------------------------------------------------------------
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  # APT_PACKAGES is a flat list that must word-split into package names.
  # shellcheck disable=SC2086
  apt-get install -y --no-install-recommends $APT_PACKAGES
  if [ "$ID:$VERSION_ID" = debian:13 ]; then
    # shellcheck disable=SC2086
    apt-get install -y --no-install-recommends $DEBIAN_13_PACKAGES
  fi

  # Library names differ between Debian 12 and Ubuntu 24.04 (t64 suffixes).
  apt_pick() {
    for name in "$@"; do
      if apt-cache policy "$name" 2>/dev/null | grep -q 'Candidate: [0-9]'; then
        printf '%s\n' "$name"; return 0
      fi
    done
    printf '%s\n' "$1"
  }
  apt_alt_resolved=""
  # APT_ALT_PACKAGES is a whitespace-separated list of colon-separated candidates.
  # shellcheck disable=SC2086
  for pair in $APT_ALT_PACKAGES; do
    apt_alt_resolved="$apt_alt_resolved $(apt_pick ${pair//:/ })"
  done
  # Resolved alternate list must also word-split into package names.
  # shellcheck disable=SC2086
  apt-get install -y --no-install-recommends $apt_alt_resolved
  log "apt packages installed"

  # --- SSH hardening ----------------------------------------------------------
  mkdir -p /etc/ssh/sshd_config.d
  cat > /etc/ssh/sshd_config.d/10-pac.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin yes
AllowUsers pac root
# OpenSSH gates remote Unix sockets on remote forwarding too. Forbid TCP listeners separately.
AllowTcpForwarding yes
PermitListen none
AllowStreamLocalForwarding yes
StreamLocalBindUnlink yes
StreamLocalBindMask 0177
# Scope passwords to root even if the provider enables them globally.
Match User root
    PasswordAuthentication yes
Match User pac
    AuthenticationMethods publickey
    PasswordAuthentication no
EOF
  if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
    systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
  fi
  log "sshd configured"

  # --- ACO system profile ------------------------------------------------------
  if [ "$ID:$VERSION_ID" = debian:13 ]; then
    aco_brand || die "could not set the ACO system name"
    if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
      hostname PAC 2>/dev/null || log "WARN: the new host name shows after a restart"
      systemctl try-restart systemd-hostnamed 2>/dev/null || true
    fi
    aco_tune || die "could not write the ACO tuning"
    # Only our own image is trimmed; a user's existing server keeps its packages.
    if [ "$PAC_BOOTSTRAP_PHASE" = bake ]; then
      aco_trim || log "WARN: unused packages were not removed"
      if command -v update-grub >/dev/null; then update-grub || log "WARN: the boot menu keeps its old name"; fi
    fi
    if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
      systemctl daemon-reload 2>/dev/null || true
      systemctl restart systemd-modules-load 2>/dev/null || true
      sysctl --system >/dev/null 2>&1 || true
    fi
    log "ACO system profile applied"
  fi

  # --- Managed server policy ---------------------------------------------------
  mkdir -p /etc/t3code
  cat > /etc/t3code/policy.json <<'EOF'
{"schemaVersion":1,"organization":"PAC","limits":{"connect":false,"telemetry":false,"updates":{"mode":"off"}}}
EOF
  chmod 644 /etc/t3code/policy.json
  chown root:root /etc/t3code/policy.json
  log "managed policy installed at /etc/t3code/policy.json"

  # --- Preinstall cloud-desktop appearance themes ------------------------------
  install_themes() (
    local data_home="$PAC_T3_HOME/userdata/desktop-session/data"
    local root="$data_home/$APPEARANCE_VERSION" scratch stage
    [ -f "$root/ready" ] && return 0
    # systemd may omit HOME. Keep root-only work outside the account even on interruption.
    scratch="$(mktemp -d /tmp/aco-appearance-XXXXXX)"
    trap 'rm -rf -- "${scratch:?}"' EXIT
    stage="$scratch/data"
    export HOME="$scratch/home"
    mkdir -m 700 "$stage" "$HOME"
    mkdir "$stage/themes" "$stage/icons" "$stage/licenses"
    export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_CACHE_HOME="$HOME/.cache"
    unset DBUS_SESSION_BUS_ADDRESS DISPLAY || true
    local name commit sha
    for spec in "WhiteSur-gtk-theme $WHITESUR_GTK_COMMIT $WHITESUR_GTK_SHA256" "WhiteSur-icon-theme $WHITESUR_ICON_COMMIT $WHITESUR_ICON_SHA256"; do
      read -r name commit sha <<<"$spec"
      curl --fail --location --retry 2 --connect-timeout 20 --max-time 180 \
        "https://codeload.github.com/vinceliuice/$name/tar.gz/$commit" -o "$stage/$name.tgz"
      printf '%s  %s\n' "$sha" "$stage/$name.tgz" | sha256sum --check --status
      mkdir "$stage/$name"
      tar -xzf "$stage/$name.tgz" --strip-components=1 -C "$stage/$name"
      for file in "$stage/$name"/LICENSE* "$stage/$name"/COPYING*; do
        [ -f "$file" ] && cp "$file" "$stage/licenses/$name-$(basename "$file")" || true
      done
    done
    sed -i 's/^MY_USERNAME=.*/MY_USERNAME="'"$PAC_USER"'"/; s|^MY_HOME=.*|MY_HOME="'"$PAC_HOME"'"|; s/^SUDO_BIN=.*/SUDO_BIN=""/; s/^silent_mode=.*/silent_mode=true/; s|^export WHITESUR_TMP_DIR=.*|export WHITESUR_TMP_DIR="'"$scratch"'/WhiteSur.lock"|' "$stage/WhiteSur-gtk-theme/libs/lib-core.sh"
    sed -i '/^  install_app$/d' "$stage/WhiteSur-gtk-theme/install.sh"
    bash "$stage/WhiteSur-gtk-theme/install.sh" -d "$stage/themes" -c light -o solid
    bash "$stage/WhiteSur-icon-theme/install.sh" -d "$stage/icons"
    test -s "$stage/themes/$GTK_THEME/gtk-3.0/gtk.css"
    test -s "$stage/themes/$GTK_THEME/xfwm4/themerc"
    test -s "$stage/icons/$ICON_THEME/index.theme"
    mkdir -p "$stage/plank/themes/WhiteSur"
    cp "$stage/themes/$GTK_THEME/plank/"*.theme "$stage/plank/themes/WhiteSur/"
    printf '%s\n' \
      "WhiteSur-gtk-theme $WHITESUR_GTK_COMMIT $WHITESUR_GTK_SHA256 MIT" \
      "WhiteSur-icon-theme $WHITESUR_ICON_COMMIT $WHITESUR_ICON_SHA256 GPL-3.0" \
      > "$stage/sources.txt"
    printf '%s\n' "$APPEARANCE_VERSION" > "$stage/ready"
    rm -rf "$stage/WhiteSur-gtk-theme" "$stage/WhiteSur-icon-theme"
    rm -f "$stage/WhiteSur-gtk-theme.tgz" "$stage/WhiteSur-icon-theme.tgz"
    chown -R "$PAC_USER:$PAC_USER" "$stage"
    mkdir -p "$data_home"
    chown "$PAC_USER:$PAC_USER" "$PAC_T3_HOME" "$PAC_T3_HOME/userdata" "$PAC_T3_HOME/userdata/desktop-session" "$data_home"
    rm -rf "$root"
    mv "$stage" "$root"
    log "desktop themes installed"
  )
  install_themes

  # Install the Stable package from Google's signed APT repository.
  install_chrome() (
    set -e
    local tmp
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    chmod 755 "$tmp"
    mkdir -p "$tmp/lists/partial"
    chmod -R 755 "$tmp"
    curl -fsSL --retry 2 https://dl.google.com/linux/linux_signing_key.pub -o "$tmp/google.asc"
    printf 'deb [arch=amd64 signed-by=%s/google.asc] https://dl.google.com/linux/chrome/deb/ stable main\n' "$tmp" > "$tmp/google.list"
    local -a source=(-o "Dir::Etc::sourcelist=$tmp/google.list" -o "Dir::Etc::sourceparts=-" -o "Dir::State::lists=$tmp/lists")
    apt-get "${source[@]}" update
    cd "$tmp"
    apt-get "${source[@]}" download google-chrome-stable
    apt-get install -y --no-install-recommends ./google-chrome-stable_*.deb
  )
  # Public disks do not redistribute Chrome or third-party Harness binaries.
  # Managed/provider disks opt in with PAC_BAKE_INCLUDE_CHROME=1 and
  # PAC_BAKE_INCLUDE_HARNESS_CLIS=1.
  if [ ! -f /etc/pac/image-version ] || [ "${PAC_BAKE_INCLUDE_CHROME:-0}" = "1" ]; then install_chrome; fi

  # --- AppArmor profile for Chrome's user-namespace sandbox (Ubuntu 23.10+) ----
  if [ -d /etc/apparmor.d ] && [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
    cat > /etc/apparmor.d/t3-chrome-headless-shell <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile t3-chrome-headless-shell /**/tools/chrome-headless-shell/*/*/chrome-headless-shell flags=(unconfined) {
  userns,

  include if exists <local/t3-chrome-headless-shell>
}

profile t3-desktop-chrome /**/tools/chrome/*/*/chrome flags=(unconfined) {
  userns,

  include if exists <local/t3-desktop-chrome>
}
EOF
    apparmor_parser -r /etc/apparmor.d/t3-chrome-headless-shell 2>/dev/null || true
  fi

  # --- Node.js ------------------------------------------------------------------
  # Node runs the ACO runtime helpers and Harness CLI integrations.
  install_node() {
    local dest=/opt/pac/node tmp
    if [ -x "$dest/bin/node" ] && [ "$("$dest/bin/node" --version)" = "v$NODE_VERSION" ]; then return 0; fi
    tmp="$(mktemp -d)"
    curl -fsSL --retry 3 "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" -o "$tmp/node.tar.xz"
    echo "$NODE_TAR_SHA256  $tmp/node.tar.xz" | sha256sum --check --status || die "node tarball sha256 mismatch"
    rm -rf "$dest.tmp" && mkdir -p "$dest.tmp"
    tar -xJf "$tmp/node.tar.xz" -C "$dest.tmp" --strip-components=1
    rm -rf "$dest" && mv "$dest.tmp" "$dest" && rm -rf "$tmp"
    for bin in node npm npx; do
      [ -e "/usr/local/bin/$bin" ] || ln -s "$dest/bin/$bin" "/usr/local/bin/$bin"
    done
    log "node $NODE_VERSION installed"
  }
  install_node

  # --- Docker --------------------------------------------------------------------
  # Apps run as containers (ARCHITECTURE 06): the runtime, as pac, calls `docker`, `docker compose`
  # and `docker buildx`. Docker's own apt repository has all three for Debian and Ubuntu; it stays
  # configured, so the system's package updates keep Docker current. A machine that already has a
  # Docker engine keeps it and only gets the plugins it lacks.
  install_docker() {
    local -a want=()
    command -v docker >/dev/null 2>&1 || want+=(docker-ce docker-ce-cli containerd.io)
    docker compose version >/dev/null 2>&1 || want+=(docker-compose-plugin)
    docker buildx version >/dev/null 2>&1 || want+=(docker-buildx-plugin)
    if [ "${#want[@]}" -gt 0 ]; then
      install -m 0755 -d /etc/apt/keyrings
      curl -fsSL --retry 3 "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc \
        || die "cannot download Docker's signing key"
      chmod a+r /etc/apt/keyrings/docker.asc
      printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' \
        "$(dpkg --print-architecture)" "$ID" "$VERSION_CODENAME" > /etc/apt/sources.list.d/docker.list
      apt-get update -y
      apt-get install -y --no-install-recommends "${want[@]}" || die "docker install failed"
    fi
    # pac runs the runtime and so the apps: it talks to the Docker daemon directly.
    getent group docker >/dev/null 2>&1 || groupadd --system docker
    usermod -aG docker "$PAC_USER"
    if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
      systemctl enable --now docker >/dev/null 2>&1 || log "WARN: the Docker service did not start; apps cannot run until it does"
    fi
    log "docker ready: $(docker --version 2>/dev/null || echo 'not found')"
  }
  install_docker
  # --- Harness CLIs ------------------------------------------------------------
  # Install the agent CLIs in aco/server/src/provider/builtInDrivers.ts for pac.
  # Match the native installers in clients/web/src/onboarding/providerReadiness.logic.ts
  # and t3/docs/user/install.md, Pi's npm package
  # from its maintenance resolver, and Antigravity's release channel from
  # aco/server/src/provider/antigravityCliRelease.ts. Each one ends up in (or linked into)
  # ~/.local/bin, which pac's login shell, and so the runtime, has on PATH. The same list, with
  # the login commands, is shared/pac-contracts/src/harnessCli.ts. Managed disks check
  # the full list at boot. Other installs can retry individual tools on the Harness page.
  PAC_CLI_PATH="$PAC_HOME/.local/bin:/opt/pac/node/bin:/usr/local/bin:/usr/bin:/bin"
  PAC_CLI_VERSIONS=/opt/pac/harness-clis.txt
  as_pac mkdir -p "$PAC_HOME/.local/bin"
  # No controlling terminal (setsid), no stdin: an installer cannot stop at a prompt.
  run_as_pac_cli() {
    as_pac env HOME="$PAC_HOME" PATH="$PAC_CLI_PATH" CODEX_NON_INTERACTIVE=1 \
      timeout "$1" setsid -w bash -c "$2" </dev/null
  }
  if [ "$ID:$VERSION_ID" = debian:13 ] && ! as_pac env PATH="$PAC_CLI_PATH" sh -c 'command -v pnpm' >/dev/null; then
    run_as_pac_cli 300 "npm install -g --ignore-scripts --no-fund --no-audit --prefix \"\$HOME/.local\" pnpm@$PNPM_VERSION" \
      || die "pnpm install failed"
  fi
  cli_install_failure() {
    if [ "$PAC_BOOTSTRAP_PHASE" = bake ] && [ -f /etc/pac/image-version ]; then
      die "$1"
    fi
    log "WARN: $1"
  }
  # install_cli NAME BIN SCRIPT [FROM] [VERSION_ARG]: runs SCRIPT unless ~/.local/bin/BIN exists; FROM is where
  # the installer puts the binary when that is not ~/.local/bin, and gets linked there.
  install_cli() {
    local name="$1" bin="$2" script="$3" from="${4:-}" version_arg="${5:---version}" version
    [ ! -f /etc/pac/image-version ] || [ "${PAC_BAKE_INCLUDE_HARNESS_CLIS:-0}" = "1" ] || return 0
    if ! as_pac test -x "$PAC_HOME/.local/bin/$bin"; then
      log "installing $name"
      if ! run_as_pac_cli 900 "$script"; then
        cli_install_failure "$name install failed"
        return 0
      fi
      if [ -n "$from" ]; then
        as_pac ln -sfn "$from" "$PAC_HOME/.local/bin/$bin" || true
      fi
    fi
    if ! as_pac test -x "$PAC_HOME/.local/bin/$bin"; then
      cli_install_failure "$name installer finished without ~/.local/bin/$bin"
      return 0
    fi
    version="$(run_as_pac_cli 60 "\"\$HOME/.local/bin/$bin\" $version_arg" 2>/dev/null)" || version=""
    version="${version%%$'\n'*}"
    printf '%s\t%s\t%s\n' "$name" "$bin" "${version:-unknown}" >> "$PAC_CLI_VERSIONS.new"
    log "$name ready (${version:-version unknown})"
  }
  : > "$PAC_CLI_VERSIONS.new"
  install_cli "Claude Code" claude 'curl -fsSL https://claude.ai/install.sh | bash'
  install_cli Codex codex 'curl -fsSL https://chatgpt.com/codex/install.sh | sh'
  # Grok's installer also names its binary `agent`; Cursor's, run after it, takes `agent` back
  # (the upstream docs sign in to Cursor with `agent login`).
  install_cli "Grok Build" grok 'curl -fsSL https://x.ai/cli/install.sh | bash' "$PAC_HOME/.grok/bin/grok"
  install_cli Cursor cursor-agent 'curl -fsS https://cursor.com/install | bash'
  install_cli OpenCode opencode \
    'curl -fsSL https://opencode.ai/install | bash -s -- --no-modify-path' "$PAC_HOME/.opencode/bin/opencode"
  install_cli Kiro kiro-cli 'curl -fsSL https://cli.kiro.dev/install | bash -s -- --no-modify-path'
  # shellcheck disable=SC2016 # $HOME expands in pac's shell, not root's.
  install_cli Pi pi 'npm install -g --ignore-scripts --prefix "$HOME/.local" @earendil-works/pi-coding-agent'
  install_cli "Muse Code" muse 'curl -fsSL https://dev.meta.ai/install.sh | bash'
  install_cli fx fx 'curl -fsSL https://fx.sh/setup.sh | bash'
  # The ACO server looks for `agy` on PATH when it has no managed Antigravity runtime.
  # shellcheck disable=SC2016 # the script runs in pac's shell.
  install_cli Antigravity agy '
    set -euo pipefail
    manifest="$(curl -fsSL --retry 3 --max-time 30 https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json)"
    version="$(jq -r ".version // empty" <<<"$manifest")"
    url="$(jq -r ".url // empty" <<<"$manifest")"
    sha="$(jq -r ".sha512 // empty" <<<"$manifest")"
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && -n "$sha" ]]
    [[ "$url" == https://storage.googleapis.com/antigravity-public/antigravity-cli/* ]]
    tmp="$(mktemp -d)"; trap "rm -rf $tmp" EXIT
    curl -fsSL --retry 3 --max-time 900 "$url" -o "$tmp/cli.tar.gz"
    echo "$sha  $tmp/cli.tar.gz" | sha512sum --check --status
    dest="$HOME/.local/share/antigravity-cli/$version"
    rm -rf "$dest" && mkdir -p "$dest" && tar -xzf "$tmp/cli.tar.gz" -C "$dest"
    exe="$(find "$dest" -type f -name antigravity -perm -u+x | head -n1)"
    [ -n "$exe" ]
    ln -sfn "$exe" "$HOME/.local/bin/agy"'
  if [ "$ID:$VERSION_ID" = debian:13 ]; then
    install_cli "Gemini CLI" gemini \
      "npm install -g --ignore-scripts --no-fund --no-audit --prefix \"\$HOME/.local\" @google/gemini-cli@$GEMINI_VERSION"
    # Jules' npm postinstall downloads a separate executable. Pin that archive directly.
    install_cli Jules jules "version=$JULES_VERSION digest=$JULES_SHA256"'
      set -euo pipefail
      work=$(mktemp -d)
      trap "rm -rf -- \"$work\"" EXIT
      curl --proto "=https" --proto-redir "=https" -fsSL --retry 3 \
        "https://storage.googleapis.com/jules-cli/v$version/jules_external_v${version}_linux_amd64.tar.gz" -o "$work/jules.tar.gz"
      echo "$digest  $work/jules.tar.gz" | sha256sum --check --status
      dest="$HOME/.local/share/jules-cli/$version"
      mkdir -p "$dest"
      tar --no-same-owner -xzf "$work/jules.tar.gz" -C "$dest" jules licenses
      ln -sfn "$dest/jules" "$HOME/.local/bin/jules"' "" version
  fi
  mv "$PAC_CLI_VERSIONS.new" "$PAC_CLI_VERSIONS"
  # uv installs the ACO-managed Python tools into ~pac/.local.
  if ! as_pac test -x "$PAC_HOME/.local/bin/uv"; then
    as_pac bash -c "curl -LsSf https://astral.sh/uv/$UV_VERSION/install.sh | env UV_NO_MODIFY_PATH=1 sh" || die "uv install failed"
  fi

  mkdir -p /opt/pac
  pins_fingerprint > "$PAC_BAKED_FILE"
  log "bake steps complete (fingerprint written to $PAC_BAKED_FILE)"
else
  log "bake steps skipped ($PAC_BAKED_FILE fingerprint matches)"
fi

if [ "$PAC_BOOTSTRAP_PHASE" = "bake" ]; then
  log "bake phase finished; instance-specific steps deferred to firstboot"
  exit 0
fi

if [ "$PAC_BOOTSTRAP_PHASE" = activate ]; then
  sha256sum --check --status /etc/pac/image-integrity.sha256 || die "invalid QCOW2 runtime index or node"
  (cd "$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION" && sha256sum --check --status < .pac-index) || die "invalid QCOW2 runtime"
fi

# --- Connection mode helper (ARCHITECTURE 01 · 1.5, 1.6, 1.9) ---------------
# pac-agent calls it after every heartbeat; aco/image/test/pac-connection.test.sh
# extracts and tests this exact text.
mkdir -p "$PAC_BIN" /etc/pac
cat > "$PAC_BIN/pac-connection" <<'PACCONN'
#!/usr/bin/python3 -I
"""Manage the cloud SSH entry points. The watcher and heartbeat share one revision fence."""
import contextlib
import fcntl
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import random
import re
import select
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

ETC = Path(os.getenv("PAC_ETC", "/etc/pac"))
FW = Path(os.getenv("PAC_FW_FILE", "/etc/nftables.d/pac-ssh.nft"))
NODE = os.getenv("PAC_NODE_BIN", "/opt/pac/bin/pac-node")
NODE_STATE = Path(os.getenv("PAC_NODE_STATE", "/var/lib/pac-node"))
SYSTEMCTL = os.getenv("PAC_SYSTEMCTL", "systemctl")
NFT = os.getenv("PAC_NFT", "nft")
SKIP = os.getenv("PAC_SKIP_FIREWALL") == "1" or (ETC / "skip-firewall").exists()
STATE = ETC / "connection-state.json"
ALLOW = ETC / "ssh-allow-from"
# Privacy gateway on the relay alone: no hop, so no public source may reach SSH. ALLOW holds this
# word instead of addresses, and the only way in is pac-relay-cloud's outbound socket.
RELAY = "relay"
RELAY_UNIT = "pac-relay-cloud.service"
UNITS = Path(os.getenv("PAC_UNIT_DIR", "/etc/systemd/system"))
TOKEN = os.environ.pop("PAC_REGISTRATION_TOKEN", "")
ERRORS = (ValueError, OSError, subprocess.SubprocessError, http.client.HTTPException)


def read(path):
    return path.read_text().strip() if path.exists() else ""


def write(path, value, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        try:
            f.write(value)
            f.flush()
            os.fchmod(f.fileno(), mode)
            os.fsync(f.fileno())
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)


@contextlib.contextmanager
def locked():
    ETC.mkdir(parents=True, exist_ok=True)
    with (ETC / "connection.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def run(*args, timeout=20):
    return subprocess.run(args, timeout=timeout, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, check=False)


def ipv4(value):
    ip = ipaddress.IPv4Address(value)
    if ip.is_unspecified or ip.is_loopback or ip.is_multicast or ip.is_reserved:
        raise ValueError("invalid hop")
    return str(ip)


def relay_capable():
    # Reported to the control plane with every policy request and heartbeat: it sends a
    # relay-only gateway policy only to a computer that says it can apply one.
    try:
        return os.access(NODE, os.X_OK) and (UNITS / RELAY_UNIT).exists()
    except OSError:
        return False


def relay_only(policy):
    if policy.get("gatewayTransport") != RELAY:
        return False
    # A relay-only policy that also names a source is contradictory: refuse it, open nothing.
    if policy.get("sshAllowFrom") or policy.get("sshAllowFromList"):
        raise ValueError("relay gateway with public sources")
    return True


def relay_ready():
    return run(SYSTEMCTL, "is-active", "--quiet", RELAY_UNIT).returncode == 0


def sources(policy):
    values = policy.get("sshAllowFromList", [policy.get("sshAllowFrom")])
    if not isinstance(values, list) or not 1 <= len(values) <= 16:
        raise ValueError("invalid hop list")
    result = set()
    for value in values:
        if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9.\-]{1,253}", value):
            raise ValueError("invalid hop")
        if "sshAllowFromList" not in policy and not re.fullmatch(r"[0-9.]+", value):
            value = socket.gethostbyname(value)
        result.add(ipv4(value))
    return sorted(result)


def render(mode, ips):
    if mode not in ("direct", "gateway") or (mode == "gateway") != bool(ips):
        raise ValueError("invalid firewall mode or hops")
    # A single nft batch replaces only our table. One rule per source keeps live comparisons stable.
    rules = "".join(f"    tcp dport 22 ip saddr {ipv4(ip)} accept\n" for ip in ips)
    return f"""# pac-{mode}{' ' if ips else ''}{','.join(ips)}
table inet pac
delete table inet pac
table inet pac {{
  chain input {{
    type filter hook input priority filter; policy accept;
    iifname "lo" accept
{rules}    tcp dport 22 counter drop
  }}
}}
"""


def live(expected):
    if not FW.exists() or FW.read_text() != expected:
        return False
    actual = run(NFT, "-s", "list", "table", "inet", "pac")
    # nft -s omits packet/byte counts. Verify the entire loaded chain, not just a disk marker.
    return actual.returncode == 0 and actual.stdout.split() == expected.split("\n", 3)[3].split()


def firewall(mode, ips):
    expected = render(mode, ips)
    if live(expected):
        return
    FW.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=FW.parent) as f:
        f.write(expected)
        f.flush()
        if run(NFT, "-c", "-f", f.name).returncode or run(NFT, "-f", f.name).returncode:
            raise ValueError("nftables rejected policy")
    write(FW, expected, 0o644)
    conf = Path("/etc/nftables.conf")
    if FW == Path("/etc/nftables.d/pac-ssh.nft") and conf.exists():
        if not re.search(r"^\s*include.*nftables\.d", conf.read_text(), re.M):
            with conf.open("a") as f:
                f.write('\ninclude "/etc/nftables.d/*.nft"\n')
    run(SYSTEMCTL, "enable", "nftables")


def active():
    status = run(SYSTEMCTL, "is-active", "--quiet", "pac-node-cloud").returncode
    if status not in (0, 3):
        raise ValueError("unknown private listener state")
    return status == 0


def ready():
    # The status listener is opened only after cloud.Run has bound the tailnet SSH port.
    if not active():
        return False
    try:
        status = run(NODE, "status", timeout=2)
        data = json.loads(status.stdout)
        return status.returncode == 0 and isinstance(data, dict) and data.get("backend_state") == "Running"
    except ERRORS:
        return False


def applied():
    if active():
        return "direct" if ready() and (SKIP or live(render("direct", []))) else ""
    if SKIP:
        return "gateway"
    allowed = read(ALLOW)
    if allowed == RELAY:
        # Confirmed only while public SSH is closed to everyone and the relay socket's service runs.
        return "gateway" if live(render("direct", [])) and relay_ready() else ""
    return "gateway" if allowed and live(render("gateway", allowed.split(","))) else ""


def direct(policy):
    versioned = policy.get("connectionRevision", 0) > 0
    if versioned and not SKIP:
        # A 443 relay can connect to loopback even if Headscale and the private listener are down.
        # Do not leave a previous gateway source authorized while waiting for the node.
        firewall("direct", [])
        if not live(render("direct", [])):
            raise ValueError("public SSH isolation unverified")
    if not os.access(NODE, os.X_OK):
        return
    tailnet = policy.get("tailnet")
    if not isinstance(tailnet, dict):
        raise ValueError("missing tailnet")
    url, name, key = (tailnet.get(k, "") for k in ("controlUrl", "hostname", "authKey"))
    if not isinstance(url, str) or not re.fullmatch(r"https://[A-Za-z0-9.:\[\]/_-]+", url):
        raise ValueError("invalid tailnet URL")
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9.-]{1,253}", name):
        raise ValueError("invalid hostname")
    if key:
        if not isinstance(key, str) or not re.fullmatch(r"[!-~]{1,4096}", key):
            raise ValueError("invalid key")
        write(ETC / "tailnet.authkey", key)
    env = f"PAC_TAILNET_URL={url}\nPAC_TAILNET_HOSTNAME={name}"
    previous = re.search(r"^PAC_TAILNET_URL=(.*)$", read(ETC / "tailnet.env") or "", re.M)
    if previous and previous.group(1) != url:
        # The account moved between Headscale and the control plane's own network. What the node
        # kept from an earlier stay on the network it enters is stale: set it aside so the next
        # poll reports that network as not joined and is handed a fresh credential.
        entered = NODE_STATE / ("pacnet.json" if url.endswith("/api/net") else "tailscaled.state")
        with contextlib.suppress(OSError):
            os.replace(entered, entered.with_name(entered.name + ".previous"))
    if read(ETC / "tailnet.env") != env:
        write(ETC / "tailnet.env", env + "\n")
        run(SYSTEMCTL, "try-restart", "pac-node-cloud")
    run(SYSTEMCTL, "enable", "--now", "pac-node-cloud")
    if versioned:
        # Report isolation immediately. Retry readiness outside the policy lock on the next poll.
        return
    # A legacy single-path controller cannot grant a relay ticket.
    for _ in range(10):
        if ready():
            if not SKIP:
                firewall("direct", [])
            return
        time.sleep(1)
    raise ValueError("private listener unavailable")


def gateway(policy):
    # Close the old path even when the supplied gateway is invalid. Never restore it on error.
    if run(SYSTEMCTL, "disable", "--now", "pac-node-cloud").returncode or active():
        raise ValueError("private listener not stopped")
    try:
        relay = relay_only(policy)
    except ERRORS:
        if not SKIP:
            firewall("direct", [])
        raise
    if relay:
        # No hop: close public SSH to everyone first, then make sure the outbound relay is up.
        if not SKIP:
            firewall("direct", [])
            if not live(render("direct", [])):
                raise ValueError("public SSH isolation unverified")
        if run(SYSTEMCTL, "enable", "--now", RELAY_UNIT).returncode or not relay_ready():
            raise ValueError("relay service unavailable")
        write(ALLOW, RELAY + "\n")
        return
    try:
        ips = sources(policy)
    except ERRORS:
        if not SKIP:
            firewall("direct", [])  # No public sources, and the private listener remains off.
        raise
    if not SKIP:
        try:
            firewall("gateway", ips)
        except ERRORS:
            # A removed hop must not remain allowed if only the replacement batch was rejected.
            firewall("direct", [])
            raise
    write(ALLOW, ",".join(ips) + "\n")


def state():
    return json.loads(read(STATE)) if STATE.exists() else {"revision": 0}


def apply(policy):
    if not isinstance(policy, dict):
        raise ValueError("invalid policy")
    mode, rev = policy.get("connectionMode"), policy.get("connectionRevision", 0)
    if mode is None:
        return {}
    if mode not in ("direct", "gateway") or type(rev) is not int or not 0 <= rev < 2**53:
        raise ValueError("invalid policy revision")
    with locked():
        old = state()
        if rev < old["revision"]:
            return {}
        if rev:
            # Auth keys rotate independently. Never persist them in the revision record.
            tailnet = policy.get("tailnet") if isinstance(policy.get("tailnet"), dict) else {}
            identity = [mode, policy.get("sshAllowFromList", policy.get("sshAllowFrom"))] if mode == "gateway" else [
                mode, tailnet.get("controlUrl"), tailnet.get("hostname")]
            if mode == "gateway" and policy.get("gatewayTransport") is not None:
                # Only when present, so a revision recorded before this field existed still matches.
                identity.append(policy.get("gatewayTransport"))
            digest = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
            if rev == old["revision"]:
                if old["digest"] != digest:
                    raise ValueError("conflicting policy for revision")
                try:
                    if verified(old, applied()):
                        return {"appliedConnectionMode": mode, "appliedConnectionRevision": rev}
                except ERRORS:
                    pass  # Reconcile the rules even when systemd cannot report readiness.
            # Fence late heartbeat responses even when applying the new revision fails.
            record = {"revision": rev, "digest": digest, "mode": mode}
            write(STATE, json.dumps(record))
        error = "gateway_unavailable" if mode == "gateway" else "tailnet_unavailable"
        try:
            (gateway if mode == "gateway" else direct)(policy)
            if not rev:
                return {}
            if SKIP:
                error = "firewall_unverified"
            elif applied() == mode:
                record["verified"] = True
                if mode == "gateway":
                    record["sources"] = read(ALLOW)
                write(STATE, json.dumps(record))
                return {"appliedConnectionMode": mode, "appliedConnectionRevision": rev}
        except ERRORS:
            if not rev:
                raise
        return failure(record, error)


def failure(record, error):
    result = {"appliedConnectionMode": "", "appliedConnectionRevision": record["revision"],
              "connectionError": "firewall_unverified" if SKIP else error}
    if record["mode"] == "direct" and not SKIP:
        # Re-check the running rules for every report. Never reuse an old isolation bit.
        try:
            if live(render("direct", [])):
                return {**result, "connectionError": "tailnet_unavailable", "directIsolated": True}
        except ERRORS:
            pass
        result["connectionError"] = "firewall_unverified"
    return result


def verified(record, mode):
    return (not SKIP and record.get("verified") and record["mode"] == mode and
            (mode != "gateway" or record.get("sources") == read(ALLOW)))


def report():
    with locked():
        current = state()
        try:
            mode = applied()
        except ERRORS:
            mode = ""
        if not current["revision"]:
            return {"appliedConnectionMode": mode}
        if verified(current, mode):
            return {"appliedConnectionMode": mode, "appliedConnectionRevision": current["revision"]}
        return failure(current, "apply_failed")


def post(endpoint, payload):
    base = urlsplit(os.environ["PAC_CONTROL_PLANE_URL"])
    if base.scheme != "https" or not base.hostname or base.username is not None or not TOKEN:
        raise ValueError("invalid control plane")
    # No redirects and no bearer in argv or logs.
    conn = http.client.HTTPSConnection(base.hostname, base.port, timeout=35)
    try:
        body = json.dumps({"serverId": os.environ["PAC_SERVER_ID"], **payload})
        conn.request("POST", base.path.rstrip("/") + "/api/runtime/connection/" + endpoint, body,
                     {"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("control request failed")
        raw = response.read(131073)
        if len(raw) > 131072:
            raise ValueError("unexpected response size")
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("unexpected response")
        return data
    finally:
        conn.close()


def wake_relay(revision):
    # Wake ticket acquisition once per ACKed policy, without interrupting established streams.
    # Verify the deployed executable is the same one running before probing its CLI as root.
    marker = ETC / "relay-notified-revision"
    unit = "pac-relay-cloud.service"
    try:
        with locked():
            if read(marker) == str(revision) or state()["revision"] != revision:
                return
            if run(SYSTEMCTL, "is-enabled", "--quiet", unit, timeout=2).returncode:
                return
            pid = run(SYSTEMCTL, "show", "-p", "MainPID", "--value", unit, timeout=2).stdout.strip()
            if not pid.isdigit() or int(pid) <= 1 or not os.path.samefile(f"/proc/{pid}/exe", NODE):
                return
            help_text = subprocess.run([NODE, "relay-cloud", "--help"], timeout=2, text=True,
                                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=True).stdout
            if "SIGUSR1" not in help_text:
                return
            if not run(SYSTEMCTL, "kill", "--kill-who=main", "-s", "USR1", unit, timeout=2).returncode:
                write(marker, str(revision))
    except ERRORS:
        # The service may be absent or in the middle of an upgrade. It has its own backoff.
        return


def wait_for_change(since):
    # Exit 0 means the control plane sent "changed". Every other exit (including a
    # pre-upgrade pac-node) falls back to HTTPS. Never put the token in argv or env.
    try:
        with subprocess.Popen([NODE, "connection-watch", str(since)], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as watcher:
            try:
                with watcher.stdin:
                    watcher.stdin.write(TOKEN.encode())
                # EOF signals exit. Keep checking the actual firewall and services
                # every 25 seconds, and reauthenticate against durable state after 5 min.
                for interval in range(1, 13):
                    if select.select([watcher.stdout], [], [], 25)[0]:
                        return watcher.wait(timeout=1) == 0
                    if interval == 12:
                        return True
                    snapshot = report()
                    if snapshot.get("appliedConnectionRevision") != since or snapshot.get("connectionError"):
                        return True
            finally:
                if watcher.poll() is None:
                    watcher.kill()
    except ERRORS:
        return False


def poll(since, wait=25):
    # One flag per kind of network: Headscale's node state, and the control plane's own (pacnet.json).
    # The control plane reads the one for the network this account is on and hands out a credential
    # when that one is missing, so moving an account between the two re-joins by itself.
    joined, net_joined = (path.exists() and path.stat().st_size > 0
                          for path in (NODE_STATE / "tailscaled.state", NODE_STATE / "pacnet.json"))
    policy = post("watch", {"sinceRevision": since, "waitSeconds": wait, "tailnetJoined": joined,
                            "netJoined": net_joined, "gatewayRelay": relay_capable(), "recoveryWake": True})
    if policy.get("wakeRecovery") is True:
        # No job or command travels on the policy channel. A busy updater is never interrupted.
        try:
            run(SYSTEMCTL, "start", "--no-block", "pac-agent.service", timeout=3)
        except ERRORS:
            pass  # The next scheduled heartbeat will pick it up.
    if since and policy.get("unchanged") is True:
        snapshot = report()
        if snapshot.get("appliedConnectionRevision") == since:
            if not snapshot.get("connectionError"):
                return since
            post("ack", snapshot)
        return 0
    if type(policy.get("connectionRevision")) is not int or policy["connectionRevision"] <= 0:
        raise ValueError("missing revision")
    result = apply(policy)
    if not result:
        raise ValueError("stale policy")
    ack = post("ack", result)
    revision = result["appliedConnectionRevision"]
    if ack.get("accepted") is not True or ack.get("connectionRevision") != revision:
        raise ValueError("policy not acknowledged")
    if not result.get("connectionError") or result.get("directIsolated"):
        wake_relay(revision)
    if result.get("connectionError"):
        print("pac-connection: policy", revision, result["connectionError"], file=sys.stderr)
        raise ValueError("policy not ready")
    return revision


def watch():
    since, delay, retry_events_at = 0, 1, 0
    while True:
        try:
            previous = since
            if since and TOKEN and time.monotonic() >= retry_events_at:
                if not wait_for_change(since):
                    # Missing WebSocket support or a network outage. Repair any gap
                    # immediately, then use legacy watches until the next probe.
                    retry_events_at = time.monotonic() + random.uniform(240, 300)
                since = poll(since, 0)
            else:
                since = poll(since)
            if since and since != previous:
                print("pac-connection: confirmed policy", since, file=sys.stderr)
            delay = 1
        except ERRORS as error:
            if delay == 1:
                print("pac-connection: retrying policy sync", type(error).__name__, file=sys.stderr)
            # Fetch the latest policy after a lost acknowledgement, including across restarts.
            since = 0
            time.sleep(random.uniform(delay / 2, delay))
            delay = min(delay * 2, 30)


def main(args):
    if args == ["watch"]:
        watch()
    elif args == ["apply"]:
        raw = sys.stdin.read()
        if raw and apply(json.loads(raw)).get("connectionError"):
            return 1
    elif args == ["applied"]:
        with locked():
            print(applied())
    elif args == ["report"]:
        print(json.dumps(report()))
    elif len(args) >= 2 and args[0] in ("firewall", "render"):
        if args[0] == "render":
            print(render(args[1], args[2:]), end="")
        else:
            with locked():
                firewall(args[1], args[2:])
                if not live(render(args[1], args[2:])):
                    raise ValueError("SSH firewall not applied")
    else:
        return 2
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except ERRORS as error:
        print("pac-connection: operation failed (" + type(error).__name__ + ")", file=sys.stderr)
        sys.exit(1)
PACCONN
chmod 755 "$PAC_BIN/pac-connection"

# --- Extra IPv4 addresses and the private network (Contabo add-ons) -----------
# The control plane hands them over in every heartbeat (`network`, platform/control-plane/worker/
# contaboNetwork.js); aco-updater pipes the response here. Addresses go on with `ip addr`, never by
# editing the provider's netplan, and only the ones this helper added are ever removed.
# pac-network.service applies the saved copy at boot. aco/image/test/pac-network.test.sh extracts
# and tests this exact text.
cat > "$PAC_BIN/pac-network" <<'PACNET'
#!/usr/bin/python3 -I
"""Put the extra IPv4 addresses and the private network address on this computer's interfaces."""
import ipaddress
import json
import os
import subprocess
import sys

IP = os.environ.get("PAC_IP_BIN", "/usr/sbin/ip")
SYS_NET = os.environ.get("PAC_SYS_NET", "/sys/class/net")
CONFIG = os.environ.get("PAC_NETWORK_CONFIG", "/etc/pac/network.json")
STATE = os.environ.get("PAC_NETWORK_STATE", "/etc/pac/network-state.json")
# Private traffic stays on the main table even when the egress tunnel (aco-egress) routes the rest.
RULE_PREF = "120"


def ip(*args, check=True):
    return subprocess.run([IP, *args], check=check, capture_output=True, text=True).stdout


def ip_json(*args):
    out = ip("-j", *args, check=False).strip()
    try:
        return json.loads(out) if out else []
    except ValueError:
        return []


def load(path, default):
    try:
        with open(path) as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return default


def save(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as handle:
        json.dump(value, handle)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def public_v4(value):
    try:
        address = ipaddress.IPv4Address(value)
    except (ValueError, TypeError):
        return None
    return str(address) if address.is_global else None


def private_v4(value, cidr):
    try:
        interface = ipaddress.IPv4Interface(f"{value}/{int(cidr)}")
    except (ValueError, TypeError):
        return None
    return interface if interface.ip.is_private else None


def addresses(dev):
    found = set()
    for link in ip_json("addr", "show", "dev", dev):
        for entry in link.get("addr_info", []):
            if entry.get("family") == "inet":
                found.add(f"{entry['local']}/{entry['prefixlen']}")
    return found


def default_dev():
    routes = ip_json("route", "show", "default")
    return routes[0].get("dev") if routes else None


def private_dev(main):
    """The one physical interface besides the main one: Contabo adds it for the private network."""
    names = []
    for name in sorted(os.listdir(SYS_NET)):
        if name in ("lo", main) or not os.path.exists(os.path.join(SYS_NET, name, "device")):
            continue
        names.append(name)
    return names[0] if len(names) == 1 else None


def apply(network):
    state = load(STATE, {"extra": [], "private": None})
    report = {"extraIpv4": [], "private": None, "error": None}
    try:
        apply_to(network, state, report)
    finally:
        # Record what is on the interfaces even after a partial failure, so a later apply can
        # still remove an address this run added.
        save(STATE, state)
    return state, report


def failed(error):
    return (error.stderr or "").strip() or type(error).__name__


def apply_to(network, state, report):
    errors = []
    main = default_dev()
    if not main:
        report["error"] = "no default route"
        return
    wanted = []
    for entry in network.get("extraIpv4") or []:
        address = public_v4((entry or {}).get("ip"))
        if address and address not in wanted:
            wanted.append(address)
    have = addresses(main)
    # Addresses this script put on the interface; only these are ever removed.
    managed = [address for address in state.get("extra", []) if isinstance(address, str)]
    for address in wanted:
        if f"{address}/32" not in have:
            try:
                ip("addr", "add", f"{address}/32", "dev", main)
            except subprocess.CalledProcessError as error:
                errors.append(f"add {address}: {failed(error)}")
                continue
        if address not in managed:
            managed.append(address)
        state["extra"] = list(managed)
    for address in list(managed):
        if address in wanted:
            continue
        if f"{address}/32" in have:
            try:
                ip("addr", "del", f"{address}/32", "dev", main)
            except subprocess.CalledProcessError as error:
                errors.append(f"del {address}: {failed(error)}")
                continue
        managed.remove(address)
    state["extra"] = managed
    report["extraIpv4"] = [address for address in wanted if address in managed]

    entry = network.get("private") or None
    previous = state.get("private")
    interface = private_v4(entry.get("ip"), entry.get("cidr") or 32) if entry else None
    if previous and (not interface or previous.get("address") != str(interface)):
        ip("addr", "del", previous["address"], "dev", previous["dev"], check=False)
        ip("rule", "del", "pref", RULE_PREF, check=False)
        state["private"] = None
    if interface:
        dev = private_dev(main)
        if not dev:
            # Contabo adds the interface at the next boot after joining (the control plane restarts once).
            errors.append("private interface not present yet")
        else:
            try:
                ip("link", "set", "dev", dev, "up")
                if str(interface) not in addresses(dev):
                    ip("addr", "add", str(interface), "dev", dev)
                state["private"] = {"dev": dev, "address": str(interface)}
                ip("rule", "del", "pref", RULE_PREF, check=False)
                ip("rule", "add", "to", str(interface.network), "lookup", "main", "pref", RULE_PREF)
                report["private"] = str(interface.ip)
            except subprocess.CalledProcessError as error:
                errors.append(f"private {interface}: {failed(error)}")
    report["error"] = "; ".join(errors) or None


def main():
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "apply":
        try:
            response = json.load(sys.stdin)
        except ValueError:
            return
        # A control plane that does not send `network` leaves things as they are.
        if not isinstance(response, dict) or not isinstance(response.get("network"), dict):
            return
        save(CONFIG, response["network"])
        network = response["network"]
    elif command == "boot":
        network = load(CONFIG, None)
        if not isinstance(network, dict):
            return
    elif command == "report":
        print(json.dumps(load(STATE + ".report", None)))
        return
    else:
        print("usage: pac-network apply|boot|report", file=sys.stderr)
        sys.exit(2)
    try:
        _, report = apply(network)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        report = {"extraIpv4": [], "private": None, "error": type(error).__name__}
    save(STATE + ".report", report)


if __name__ == "__main__":
    main()
PACNET
chmod 755 "$PAC_BIN/pac-network"

# --- 网页访问地址 (<name>.pac.computer) -----------------------------------------
# The control plane names this computer's address in every heartbeat (`web`, platform/control-plane/
# worker/webHost.js): a Cloudflare-proxied record to this computer's IPv4. pac-web installs Caddy,
# which gets the certificate and proxies to ACO on 127.0.0.1:3773 keeping the visitor's Host, and
# lets only Cloudflare's ranges reach 80/443 (its own nftables table, beside pac-connection's).
# A visitor without an ACO session is sent to /pac/web-login, which signs in with the PAC account.
# `apply` only saves the setting and starts pac-web.service, which does the slow part (apt, Caddy).
# aco/image/test/pac-web.test.sh extracts and tests this exact text.
cat > "$PAC_BIN/pac-web" <<'PACWEB'
#!/usr/bin/python3 -I
"""Serve this computer's ACO at its <name>.pac.computer address through Caddy, for Cloudflare only."""
from contextlib import contextmanager
import hashlib
import ipaddress
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

CONFIG = os.environ.get("PAC_WEB_CONFIG", "/etc/pac/web.json")
REPORT = os.environ.get("PAC_WEB_REPORT", "/etc/pac/web-report.json")
INSTALL = CONFIG + ".installing"
AGENT = os.path.join(os.path.dirname(CONFIG), "agent.env")
CADDYFILE = os.environ.get("PAC_WEB_CADDYFILE", "/etc/caddy/Caddyfile")
NFT_FILE = os.environ.get("PAC_WEB_NFT", "/etc/nftables.d/pac-web.nft")
NFT = os.environ.get("PAC_NFT_BIN", "/usr/sbin/nft")
SYSTEMCTL = os.environ.get("PAC_SYSTEMCTL", "systemctl")
APT_GET = os.environ.get("PAC_APT_GET", "apt-get")
UPSTREAM = os.environ.get("PAC_WEB_UPSTREAM", "127.0.0.1:3773")
HOST = re.compile(r"^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
MARK = "# Managed by pac-web (ACO)."
CONFLICT = "已有自定义 Caddyfile，已保留原配置。请先处理站点冲突，再启用网页访问。"
# The retry page must work without ACO or its assets. Do not include proxy errors or request data.
# Caddy expands braces in respond bodies. Use arrays and keep this script self-contained.
OFFLINE = """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>Can't connect to the cloud computer · PAC</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;font:14px/22px Montserrat,MiSans,system-ui,sans-serif;
background:light-dark(#fff,#0a0a0c);color:light-dark(#121214,#f1f3f7)">
<main style="text-align:center;padding:24px;background:radial-gradient(ellipse at 50% 45%,#5b7cff33,transparent 65%)">
<svg aria-hidden="true" width="104" height="88" viewBox="0 0 104 88" fill="none" stroke="currentColor" stroke-width="2">
<path d="M12 32 Q52 108 92 12" style="filter:drop-shadow(0 5px 8px #4fd6e8) drop-shadow(0 15px 14px #5b7cff)"/></svg>
<h1 style="font-size:18px;line-height:26px;font-weight:600">Can't connect to the cloud computer</h1>
<p style="margin:8px 0 24px">Try again later or check whether it’s on in My computers.</p>
<a href="" style="display:inline-block;color:Canvas;background:CanvasText;padding:7px 20px;border-radius:99px;text-decoration:none">Reconnect</a>
<a href="https://www.pac.computer/computers" rel="noreferrer" style="color:inherit;margin-left:16px">My computers</a>
</main>
<script>
const messages = [
  ["en", "Can't connect to the cloud computer", "Try again later or check whether it’s on in My computers.", "Reconnect", "My computers"],
  ["de", "Keine Verbindung zum Cloud-PC", "Versuche es später erneut oder prüfe unter „Meine Computer“, ob der Cloud-PC eingeschaltet ist.", "Erneut verbinden", "Meine Computer"],
  ["es", "No se puede conectar al equipo en la nube", "Vuelve a intentarlo más tarde o comprueba si está encendido en «Mis equipos».", "Volver a conectar", "Mis equipos"],
  ["fr", "Connexion à l’ordinateur cloud impossible", "Réessayez plus tard ou vérifiez dans « Mes ordinateurs » si l’ordinateur est allumé.", "Se reconnecter", "Mes ordinateurs"],
  ["ja", "クラウドコンピューターに接続できません", "しばらくしてから再試行するか、「マイコンピューター」で起動状態を確認してください。", "再接続", "マイコンピューター"],
  ["ko", "클라우드 컴퓨터에 연결할 수 없습니다", "잠시 후 다시 시도하거나 ‘내 컴퓨터’에서 전원이 켜져 있는지 확인하세요.", "다시 연결", "내 컴퓨터"],
  ["pl", "Nie można połączyć się z komputerem w chmurze", "Spróbuj ponownie później lub sprawdź w sekcji „Moje komputery”, czy komputer jest włączony.", "Połącz ponownie", "Moje komputery"],
  ["pt-BR", "Não foi possível conectar ao computador na nuvem", "Tente novamente mais tarde ou veja em “Meus computadores” se ele está ligado.", "Reconectar", "Meus computadores"],
  ["ru", "Не удаётся подключиться к облачному компьютеру", "Повторите попытку позже или проверьте в разделе «Мои компьютеры», включён ли он.", "Подключиться снова", "Мои компьютеры"],
  ["sv", "Det går inte att ansluta till molndatorn", "Försök igen senare eller kontrollera under Mina datorer att datorn är påslagen.", "Anslut igen", "Mina datorer"],
  ["zh", "暂时连不上云电脑", "稍后重试，或在「我的电脑」里查看开机状态。", "重新连接", "我的电脑"]
];
const tags = (navigator.languages || [navigator.language]).map(tag => tag.toLowerCase().replaceAll("_", "-"));
const codes = tags.filter(tag => !/^zh-(hant|tw|hk|mo)(-|$)/.test(tag)).map(tag => tag.split("-")[0]);
const [lang, title, hint, retry, computers] = codes.map(code => messages.find(row => row[0].split("-")[0] === code)).find(Boolean) || messages[0];
document.documentElement.lang = lang === "zh" ? "zh-Hans" : lang;
document.title = title + " · PAC";
document.querySelector("h1").textContent = title;
document.querySelector("p").textContent = hint;
document.links[0].textContent = retry;
document.links[1].textContent = computers;
</script></body></html>""".replace("\n", "")


def load(path, default):
    try:
        with open(path) as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return default


def save(path, value):
    with staged(path, json.dumps(value), mode=0o600) as candidate:
        os.replace(candidate, path)


@contextmanager
def staged(path, text, mode=0o644):
    """Validate a candidate on the same filesystem before publishing it."""
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    handle = tempfile.NamedTemporaryFile("w", dir=directory, prefix=".pac-web-", delete=False)
    try:
        with handle:
            handle.write(text)
            os.fchmod(handle.fileno(), mode)
        yield handle.name
    finally:
        if os.path.exists(handle.name):
            os.remove(handle.name)


RESERVED_PATHS = frozenset((
    "api ws oauth mcp pac pair share chat files bots apps tasks desktop settings onboarding space memory "
    "computers create new draft linked issues pull-requests usage workflows approve-agent connect-agent "
    "connect guest projects threads welcome assets pac-icons static login logout auth admin app-center downloads "
    "health favicon robots cdn-cgi"
).split())


def app_domains(web):
    """Validate the complete path map before writing any site rules."""
    domains = web.get("appDomains", [])
    if not isinstance(domains, list) or len(domains) > 10:
        raise ValueError("bad app domains")
    paths, ids = set(), set()
    for app in domains:
        if not isinstance(app, dict) or set(app) != {"appId", "slug"}:
            raise ValueError("bad app path")
        app_id, slug = app["appId"], app["slug"]
        if not isinstance(app_id, str) or not re.fullmatch(r"custom\.[a-z0-9][a-z0-9._-]{0,55}", app_id):
            raise ValueError("bad app id")
        if (not isinstance(slug, str) or len(slug) > 32 or slug in RESERVED_PATHS
                or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug)):
            raise ValueError("bad app path")
        if slug in paths or app_id in ids:
            raise ValueError("duplicate app path")
        paths.add(slug)
        ids.add(app_id)
    return domains


def parse(web):
    """The control plane's `web` as host, IPv4/IPv6 sources and app paths, or None to turn it off."""
    if web is None:
        return None
    if not isinstance(web, dict):
        raise ValueError("web is not an object")
    host = web.get("host")
    if not isinstance(host, str) or not HOST.fullmatch(host):
        raise ValueError("bad host")
    if "revision" in web and not revision(web):
        raise ValueError("bad revision")
    sources = web.get("sources")
    if not isinstance(sources, list) or not all(isinstance(item, str) for item in sources):
        raise ValueError("bad sources")
    v4, v6 = [], []
    for source in sources:
        network = ipaddress.ip_network(source, strict=False)
        (v4 if network.version == 4 else v6).append(str(network))
    if not v4:
        raise ValueError("no sources")
    return host, v4, v6, app_domains(web)


def revision(web):
    value = web.get("revision") if isinstance(web, dict) else None
    return value if type(value) is int and 0 < value < 2**53 else None


def app_routes(host, domains):
    if not domains:
        return "", ""
    # Caddy normalizes paths for matching. Require the original prefix too, and never
    # let ambiguous escaped or dot segments cross between an app and the desktop.
    matchers, routes, paths, slugs = [], [], [], []
    for app in domains:
        slug = app["slug"]
        slugs.append(slug)
        paths.append(f"/{slug} /{slug}/*")
        matchers.append(f"""\t@app_{slug} {{
\t\tpath /{slug} /{slug}/*
\t\texpression `{{http.request.orig_uri}}.matches('^/{slug}([/?]|$)')`
\t}}
""")
        routes.append(f"""\t\troute @app_{slug} {{
\t\t\theader {{
\t\t\t\tCache-Control "private, no-store, no-transform"
\t\t\t\tReferrer-Policy no-referrer
\t\t\t\tdefer
\t\t\t}}
\t\t\treverse_proxy 127.0.0.1:17469 {{
\t\t\t\theader_up Host {host}
\t\t\t\theader_up X-Pac-App-Id {app["appId"]}
\t\t\t\theader_up X-Pac-App-Slug {slug}
\t\t\t\theader_up -Authorization
\t\t\t\theader_up -Proxy-Authorization
\t\t\t\theader_up -Forwarded
\t\t\t\theader_up -X-Pac-Web-Access
\t\t\t\theader_up -X-Pac-Web-Return
\t\t\t}}
\t\t}}
""")
    matchers.append(f"""\t@invalidAppPath path {" ".join(paths)}
\t@invalidAppPrefix expression `{{http.request.orig_uri}}.matches('^/({"|".join(slugs)})([/?]|$)')`
""")
    routes.append("\t\trespond @invalidAppPath 404\n\t\trespond @invalidAppPrefix 404\n")
    return "".join(matchers), "".join(routes)


def caddyfile(host, domains):
    matchers, routes = app_routes(host, domains)
    return f"""{MARK} Changes here are replaced.
{host} {{
\t# The App pages under /pac also have API routes. Only a browser navigation opens a page.
\t@signin {{
\t\tmethod GET
\t\tpath / /chat /chat/ /files /files/ /bots /bots/ /apps /apps/ /tasks /tasks/
\t\tnot header Cookie *t3_session*
\t}}
\t@page {{
\t\tmethod GET
\t\theader Sec-Fetch-Mode navigate
\t\tpath_regexp pages ^/(pac/(bots|files|desktop|settings|onboarding|space|memory|computers|create)(/.*)?|(draft|[a-fA-F0-9-]{{36}})/[a-fA-F0-9-]{{36}})$
\t\tnot header Cookie *t3_session*
\t}}
\t@download {{
\t\tmethod GET
\t\t# Match the original segments too. Caddy cleans dot segments before path_regexp.
\t\texpression `{{http.request.orig_uri}}.matches('^/share/[^%/?]+/[^/?]+([?].*)?$')`
\t\tpath_regexp share ^/share/[A-Za-z0-9_-]+[.][0-9a-z]+[.][A-Za-z0-9_-]+/[^/]+$
\t}}
\t@invalidShare path /share /share/*
\t@private path /pair /pair/ /pac/web-login /pac/web-login/* /pac/app/* /pac/share/*
\t@unboundApp expression `{{http.request.orig_uri}}.matches('^/[a-z0-9-]+/_pac([/?]|$)')`
{matchers}\troute {{
\t\trequest_header -X-Pac-App-Id
\t\trequest_header -X-Pac-App-Slug
{routes}\t\t# An open app may still try to use its private URL after the owner unbinds it.
\t\trespond @unboundApp 404
\t\t# Preserve the original escaped path and query, including on Caddy 2.6.
\t\trequest_header X-Pac-Web-Access 1
\t\trequest_header -X-Pac-Web-Return
\t\trequest_header @signin X-Pac-Web-Return {{http.request.orig_uri}}
\t\trequest_header @page X-Pac-Web-Return {{http.request.orig_uri}}
\t\trewrite @signin /pac/web-login?
\t\trewrite @page /pac/web-login?
\t\t# Only the signed link reaches the public download handler. ACO verifies it on every GET.
\t\troute @download {{
\t\t\trequest_header -Cookie
\t\t\trequest_header -Authorization
\t\t\turi path_regexp ^/share/ /pac/share/
\t\t}}
\t\trespond @invalidShare 404
\t\theader @private {{
\t\t\tCache-Control "private, no-store, no-transform"
\t\t\tReferrer-Policy no-referrer
\t\t\tdefer
\t\t}}
\t\treverse_proxy {UPSTREAM}
\t}}
\thandle_errors {{
\t\t@offline {{
\t\t\tmethod GET
\t\t\theader Accept *text/html*
\t\t}}
\t\thandle @offline {{
\t\t\theader Cache-Control no-store
\t\t\theader Referrer-Policy no-referrer
\t\t\theader Content-Type "text/html; charset=utf-8"
\t\t\trespond `{OFFLINE}` 503
\t\t}}
\t\trespond "{{err.status_code}}" {{err.status_code}}
\t}}
}}
"""


def ruleset(v4, v6):
    lines = [
        "table inet pacweb",
        "delete table inet pacweb",
        "table inet pacweb {",
        "  chain input {",
        "    type filter hook input priority -1; policy accept;",
        '    iifname "lo" accept',
        f"    tcp dport {{ 80, 443 }} ip saddr {{ {', '.join(v4)} }} accept",
    ]
    if v6:
        lines.append(f"    tcp dport {{ 80, 443 }} ip6 saddr {{ {', '.join(v6)} }} accept")
    lines += ["    tcp dport { 80, 443 } counter drop", "  }", "}", ""]
    return "\n".join(lines)


def run(*args, timeout=120):
    return subprocess.run(list(args), check=True, capture_output=True, text=True, timeout=timeout)


class CaddyConflict(Exception):
    pass


def our_install():
    # Only our own interrupted package install may leave an unmarked example site.
    record = load(INSTALL, {})
    return isinstance(record, dict) and record.get("site") == CADDYFILE


def forget_install():
    if os.path.isfile(INSTALL):
        os.remove(INSTALL)


def read_caddyfile(*, installing=False):
    if os.path.islink(CADDYFILE) or (os.path.exists(CADDYFILE) and not os.path.isfile(CADDYFILE)):
        raise CaddyConflict
    try:
        with open(CADDYFILE, "rb") as handle:
            data = handle.read()
    except FileNotFoundError:
        return None
    except OSError:
        raise CaddyConflict
    if not data.startswith(MARK.encode()):
        # apt can create the package's example site during installation. Never assume that
        # an unmarked file is that example just because Caddy has just been installed.
        if not installing:
            raise CaddyConflict
        files = run("dpkg-query", "-W", "-f=${Conffiles}", "caddy", timeout=3).stdout
        digest = hashlib.md5(data, usedforsecurity=False).hexdigest()
        if not any(line.split() == [CADDYFILE, digest] for line in files.splitlines()):
            raise CaddyConflict
    try:
        return data.decode()
    except UnicodeDecodeError:
        raise CaddyConflict


def firewall_off():
    subprocess.run([NFT, "delete", "table", "inet", "pacweb"], capture_output=True)
    if os.path.exists(NFT_FILE):
        os.remove(NFT_FILE)


def rule_digest():
    # -s omits counters. Compare nft's own canonical output, including its set ordering.
    rules = run(NFT, "-s", "list", "table", "inet", "pacweb", timeout=3).stdout
    if "drop" not in rules.split():
        raise ValueError("web firewall not active")
    return hashlib.sha256(rules.encode()).hexdigest()


def current_site(web, report):
    """Re-read the live service and firewall even when the desired host hasn't changed."""
    if not isinstance(report, dict) or not report.get("_rules"):
        return False
    try:
        host, v4, v6, domains = parse(web)
        if (report.get("host") != host or report.get("revision") != revision(web)
                or report.get("appDomains") != web.get("appDomains")
                or read_caddyfile() != caddyfile(host, domains)):
            return False
        with open(NFT_FILE) as handle:
            if handle.read() != ruleset(v4, v6):
                return False
        run(SYSTEMCTL, "is-active", "--quiet", "caddy", timeout=3)
        return report["_rules"] == rule_digest()
    except (CaddyConflict, OSError, ValueError, TypeError, subprocess.SubprocessError):
        return False


def https_ready(host):
    # Test the local origin with the real host/SNI, CA trust and ACO login route.
    # Neither follow the redirect nor send the control plane any credentials.
    try:
        identity = {}
        with open(AGENT) as handle:
            for line in handle:
                key, _, value = line.strip().partition("=")
                if key in ("PAC_SERVER_ID", "PAC_CONTROL_PLANE_URL"):
                    identity[key] = value.strip("'\"")
        server = identity["PAC_SERVER_ID"]
        origin = identity["PAC_CONTROL_PLANE_URL"].rstrip("/")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", server) or not origin.startswith("https://"):
            return False
        response = run("curl", "-q", "-sS", "--noproxy", "*", "--proto", "=https",
                       "--connect-timeout", "2", "--max-time", "5", "--resolve", f"{host}:443:127.0.0.1",
                       "-o", os.devnull, "-w", "%{http_code}\n%{redirect_url}", f"https://{host}/", timeout=6)
        return response.stdout == f"302\n{origin}/api/servers/{server}/web-login?return=%2F"
    except (KeyError, OSError, ValueError, subprocess.SubprocessError):
        return False


def failed(web, message):
    report = {"host": web.get("host") if isinstance(web, dict) else None, "ok": False, "error": message}
    if revision(web):
        report["revision"] = revision(web)
        report["checkedAt"] = time.time_ns() // 1_000_000
    return report


def checked(web, report):
    # Only a successful apply records _rules. In particular, never refresh the
    # timestamp of a stale report merely because we received another heartbeat.
    if not isinstance(report, dict) or not report.get("host"):
        return report
    if not report.get("_rules") and report.get("ok") is False:
        return report
    if not current_site(web, report):
        return failed(web, "网页网关或访问规则尚未生效。")
    if not https_ready(report["host"]):
        return failed(web, "正在等待 HTTPS 证书或网页登录服务。")
    return {**report, "ok": True, "error": None, "verified": True, "checkedAt": time.time_ns() // 1_000_000}


def configure(web):
    target = parse(web)
    if target is None:
        # Disabling mid-install must keep the provenance of an untouched package
        # example so that re-enabling the same address can finish the install.
        try:
            current = read_caddyfile(installing=our_install())
        except CaddyConflict:
            current = None
        if current is not None:
            run(SYSTEMCTL, "disable", "--now", "caddy")
        if current is None or current.startswith(MARK):
            forget_install()
        if os.path.exists(NFT_FILE):
            firewall_off()
        return {"host": None, "ok": True, "error": None}
    host, v4, v6, domains = target
    installing = our_install()
    current = read_caddyfile(installing=installing)
    if not shutil.which("caddy") or (installing and load(INSTALL, {}).get("pending")):
        if current is None or installing:
            installing = True
            save(INSTALL, {"site": CADDYFILE, "pending": True})
        env = dict(os.environ, DEBIAN_FRONTEND="noninteractive")
        subprocess.run([APT_GET, "update"], capture_output=True, timeout=300, env=env)
        subprocess.run([APT_GET, "install", "-y", "caddy"], check=True, capture_output=True, timeout=600, env=env)
        current = read_caddyfile(installing=installing)
        if installing:
            save(INSTALL, {"site": CADDYFILE, "pending": False})
    wanted = caddyfile(host, domains)
    with staged(CADDYFILE, wanted) as site, staged(NFT_FILE, ruleset(v4, v6)) as rules:
        run("caddy", "validate", "--config", site, "--adapter", "caddyfile")
        run(NFT, "-c", "-f", rules)
        if read_caddyfile(installing=installing) != current:
            raise CaddyConflict
        run(NFT, "-f", rules)
        try:
            digest = rule_digest()
            if read_caddyfile(installing=installing) != current:
                raise CaddyConflict
            if current != wanted:
                os.replace(site, CADDYFILE)
            run(SYSTEMCTL, "enable", "caddy")
            active = subprocess.run([SYSTEMCTL, "is-active", "--quiet", "caddy"]).returncode == 0
            run(SYSTEMCTL, "reload" if active else "restart", "caddy")
        except (CaddyConflict, OSError, ValueError, subprocess.SubprocessError):
            # A failed reload leaves Caddy on the previous site. Keep that state on reboot too.
            if os.path.exists(NFT_FILE):
                run(NFT, "-f", NFT_FILE)
            else:
                firewall_off()
            if current != wanted and read_caddyfile(installing=installing) == wanted:
                if current is None:
                    os.remove(CADDYFILE)
                else:
                    with staged(CADDYFILE, current) as previous:
                        os.replace(previous, CADDYFILE)
            raise
        os.replace(rules, NFT_FILE)
    forget_install()
    report = {"host": host, "_rules": digest}
    if revision(web):
        report["revision"] = revision(web)
    if "appDomains" in web:
        report["appDomains"] = domains
    # Leave a valid configuration installed while Caddy obtains a certificate.
    # Re-probe on every heartbeat without forcing reloads during ACME issuance.
    return {**report, **checked(web, report)}


def main():
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "apply":
        try:
            response = json.load(sys.stdin)
        except ValueError:
            return
        # A control plane that does not send `web` leaves things as they are.
        if not isinstance(response, dict) or "web" not in response:
            return
        web = response["web"]
        report = load(REPORT, None)
        previous = load(CONFIG, "missing")
        if revision(web) and revision(previous) and revision(web) < revision(previous):
            return
        unchanged = previous == web
        if not unchanged:
            save(CONFIG, web)
        if web is not None:
            try:
                read_caddyfile(installing=our_install())
            except CaddyConflict:
                forget_install()
                conflict = failed(web, CONFLICT)
                if report != conflict:
                    save(REPORT, conflict)
                return
            except (OSError, subprocess.SubprocessError):
                pass  # Package metadata may be temporarily unavailable during apt.
        if unchanged and isinstance(report, dict):
            if web is None and report.get("host") is None and report.get("ok"):
                return
            if current_site(web, report):
                return
        try:
            run(SYSTEMCTL, "start", "--no-block", "pac-web.service", timeout=5)
        except (OSError, subprocess.SubprocessError):
            save(REPORT, failed(web, "网页网关启动失败，系统会自动重试。"))
        return
    if command == "boot":
        web = load(CONFIG, "missing")
        if web == "missing":
            return
    elif command == "report":
        report = checked(load(CONFIG, None), load(REPORT, None))
        if isinstance(report, dict):
            report.pop("_rules", None)
        print(json.dumps(report))
        return
    elif command == "render":
        target = parse(json.load(sys.stdin))
        if target:
            print(caddyfile(target[0], target[3]), end="")
            print(ruleset(target[1], target[2]), end="")
        return
    else:
        print("usage: pac-web apply|boot|report|render", file=sys.stderr)
        sys.exit(2)
    try:
        report = configure(web)
    except CaddyConflict:
        forget_install()
        report = failed(web, CONFLICT)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        detail = getattr(error, "stderr", "") or ""
        report = failed(web, (type(error).__name__ + ": " + detail.strip().splitlines()[-1])[:300]
                        if detail.strip() else type(error).__name__)
    save(REPORT, report)


if __name__ == "__main__":
    main()
PACWEB
chmod 755 "$PAC_BIN/pac-web"

# --- Initial firewall: SSH only from the assigned gateway hop -----------------
# On the factory disk, keep public SSH closed until a verified gateway or the
# first heartbeat establishes the account's connection policy.
if [ "$PAC_BOOTSTRAP_PHASE" = activate ] && [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
  if [ -n "$PAC_SSH_ALLOW_FROM" ]; then
    "$PAC_BIN/pac-connection" firewall gateway "$PAC_SSH_ALLOW_FROM" || die "cannot restrict SSH to the gateway"
    printf '%s\n' "$PAC_SSH_ALLOW_FROM" > /etc/pac/ssh-allow-from
  else
    "$PAC_BIN/pac-connection" firewall direct || die "cannot close public SSH"
    rm -f /etc/pac/ssh-allow-from
  fi
elif [ -n "$PAC_SSH_ALLOW_FROM" ] && [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
  if printf '%s' "$PAC_SSH_ALLOW_FROM" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'; then
    printf '%s\n' "$PAC_SSH_ALLOW_FROM" > /etc/pac/ssh-allow-from
    "$PAC_BIN/pac-connection" firewall gateway "$PAC_SSH_ALLOW_FROM" || log "WARN: nftables apply failed"
    log "firewall: ssh limited to $PAC_SSH_ALLOW_FROM"
  else
    log "WARN: PAC_SSH_ALLOW_FROM '$PAC_SSH_ALLOW_FROM' is not an IPv4, skipping firewall"
  fi
fi

# --- Instance SSH key ---------------------------------------------------------
mkdir -p "$PAC_HOME/.ssh"
printf '%s\n' "$PAC_SSH_PUBLIC_KEY" > "$PAC_HOME/.ssh/authorized_keys"
chmod 700 "$PAC_HOME/.ssh"
chmod 600 "$PAC_HOME/.ssh/authorized_keys"
chown -R "$PAC_USER:$PAC_USER" "$PAC_HOME/.ssh"

# --- App-triggered heartbeat ---------------------------------------------------
# A connected App asks for an immediate heartbeat when the mode changes
# (01 · 1.9 step 3): pac may start the agent unit, nothing else.
if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
  systemctl_bin="$(command -v systemctl || echo /usr/bin/systemctl)"
  printf 'pac ALL=(root) NOPASSWD: %s start --no-block pac-agent.service, %s restart --no-block pac-agent.service\n' "$systemctl_bin" "$systemctl_bin" > /etc/sudoers.d/80-pac-agent
  chmod 440 /etc/sudoers.d/80-pac-agent
  visudo -cf /etc/sudoers.d/80-pac-agent >/dev/null || rm -f /etc/sudoers.d/80-pac-agent
fi

# --- Runtime install (control plane only; never GitHub/npm at install time) --
# The runtime's service environment: its own libraries, the independent App Center feed and base skills that
# ship inside the runtime archive, and per-machine overrides from /etc/pac/runtime.local.env.
write_service_env() {
  printf 'PATH=%s/.local/bin:/opt/pac/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin\n' "$PAC_HOME"
  printf 'LD_LIBRARY_PATH=%s/lib\n' "$1"
  printf 'T3CODE_HOST=127.0.0.1\nT3CODE_PORT=3773\n'
  printf 'PAC_APPS_CATALOG_URL=%s/app-center/catalog.json\n' "${PAC_CONTROL_PLANE_URL%/}"
  if [ -s "$1/pac-system/everos/SHA256SUMS" ]; then
    printf 'PAC_EVEROS_DIR=%s/.local/share/aco-components/everos/%s\n' "$PAC_HOME" "$(sha256sum "$1/pac-system/everos/SHA256SUMS" | cut -d' ' -f1)"
  fi
  [ -x "$1/pac-cli/pac" ] && printf 'PAC_CLI_DIR=%s/pac-cli\n' "$1"
  [ -d "$1/pac-skills" ] && printf 'PAC_SKILLS_DIR=%s/pac-skills\n' "$1"
  [ -d "$1/pac-proto" ] && printf 'PAC_PROTO_DIR=%s/pac-proto\n' "$1"
  [ -d "$1/pac-desktop" ] && printf 'PAC_DESKTOP_ASSETS_DIR=%s/pac-desktop\n' "$1"
  [ -f /etc/pac/runtime.local.env ] && cat /etc/pac/runtime.local.env
  return 0
}

# The boot service runs the runtime pinned under ~/.t3/runtime/versions/<cli version>/ and
# downloads the upstream build when that folder is missing. Pin the PAC runtime there first.
pin_runtime() {
  local src="$1" version dir
  version="$(LD_LIBRARY_PATH="$src/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$src/t3" --version | sed -E 's/.*v([^[:space:]]+)[[:space:]]*$/\1/')"
  [ -n "$version" ] || die "cannot read the runtime version from $src/t3"
  dir="$PAC_HOME/.t3/runtime/versions/$version"
  mkdir -p "$(dirname "$dir")"
  rm -rf "$dir.pac-new"
  cp -a "$src/." "$dir.pac-new"
  printf '%s\n' "$version" > "$dir.pac-new/.install-complete"
  chown -R "$PAC_USER:$PAC_USER" "$PAC_HOME/.t3"
  rm -rf "$dir" && mv "$dir.pac-new" "$dir"
  log "ACO server runtime pinned at $version"
  PAC_PIN_DIR="$dir"
}

# Retry the same signed payload through the control plane if its CDN is unavailable.
# Metadata never switches route. Keep partial bytes across a failed transfer.
fetch() {
  local url="$1" out="$2" sha="${3:-}" try status
  for try in 1 2 3 4 5; do
    status=0
    curl -fsSL -C - --connect-timeout 20 --speed-limit 2048 --speed-time 60 --max-time 7200 "$url" -o "$out" || status=$?
    case "$status" in
      0)
        if [ -z "$sha" ] || echo "$sha  $out" | sha256sum --check --status; then return 0; fi
        rm -f "$out"
        [ "$try" = 1 ] || return 1 ;;
      33 | 36) [ "$try" = 1 ] && [ -n "$sha" ] || rm -f "$out" ;;
    esac
    if [ "$try" = 1 ] && [ -n "$sha" ]; then url="$url?source=worker"; continue; fi
    [ "$status" != 22 ] || return 1
    sleep 5
  done
  return 1
}
install_runtime() {
  local version="$1" base dest manifest
  base="$PAC_CONTROL_PLANE_URL/runtime/$version"
  dest="$PAC_RUNTIME_ROOT/$version"
  manifest="$(mktemp)"
  fetch "$base/manifest.json" "$manifest" || die "cannot download the manifest of runtime $version"
  fetch_manifest_signature "$base/manifest.sig" "$manifest.sig" || die "cannot download the signature of runtime $version"
  manifest_signature_ok "$manifest" "$manifest.sig" "$version" || die "the manifest of runtime $version failed its signature check"
  rm -f "$manifest.sig"
  # A signed manifest of another release must not pass for this one (replay of an older release).
  [ "$(jq -r '.version // empty' "$manifest")" = "$version" ] || die "the manifest of runtime $version names another release"
  local exe_sha arc_sha zst_sha tmp
  exe_sha="$(jq -r '.assets["t3-linux-x64"].sha256 // empty' "$manifest")"
  arc_sha="$(jq -r '.assets["runtime-linux-x64.tar.gz"].sha256 // empty' "$manifest")"
  zst_sha="$(jq -r '.assets["runtime-linux-x64.tar.zst"].sha256 // empty' "$manifest")"
  # Only reuse the root-owned factory installation, never an account's service copy.
  if [ -f /etc/pac/image-version ] && [ "$(cat /etc/pac/image-version)" = "$version" ] &&
    [ -s "$dest/.pac-index" ] && [ -x "$dest/t3" ] &&
    [ "$(cat /etc/pac/image-runtime.sha256)" = "$zst_sha" ] &&
    (cd "$dest" && sha256sum --check --status < .pac-index) &&
    echo "$(jq -er '.assets["pac-node-linux-amd64"].sha256' "$manifest")  $PAC_BIN/pac-node" | sha256sum --check --status; then
    rm -f "$manifest"
    ln -sfn "$dest/t3" /usr/local/bin/t3
    mkdir -p "$PAC_T3_HOME"
    write_service_env "$dest" > "$PAC_T3_HOME/service.env"
    chown "$PAC_USER:$PAC_USER" "$PAC_T3_HOME" "$PAC_T3_HOME/service.env"
    return 0
  fi
  mkdir -p "$PAC_RUNTIME_ROOT"
  tmp="$(mktemp -d "$PAC_RUNTIME_ROOT/.dl.XXXXXX")"
  rm -rf "$dest.tmp"
  mkdir -p "$dest.tmp"
  # One zstd archive of the whole runtime when the release has it (less than half the download);
  # each installed file is then checked against the release's index.
  if [ -n "$zst_sha" ] && command -v zstd >/dev/null 2>&1 \
    && fetch "$base/runtime-linux-x64.tar.zst" "$tmp/runtime.tar.zst" "$zst_sha" \
    && zstd -dqc "$tmp/runtime.tar.zst" | tar -xf - -C "$dest.tmp" --strip-components=1 \
    && [ -s "$dest.tmp/.pac-index" ] && (cd "$dest.tmp" && sha256sum --check --status < .pac-index); then
    :
  else
    [ -n "$exe_sha" ] || die "manifest for $version lacks assets.t3-linux-x64.sha256"
    [ -n "$arc_sha" ] || die "manifest for $version lacks assets.runtime-linux-x64.tar.gz.sha256"
    rm -rf "$dest.tmp" && mkdir -p "$dest.tmp"
    fetch "$base/runtime-linux-x64.tar.gz" "$tmp/runtime.tar.gz" "$arc_sha" || die "cannot download or verify runtime $version"
    fetch "$base/t3-linux-x64" "$tmp/t3" "$exe_sha" || die "cannot download or verify runtime $version"
    tar -xzf "$tmp/runtime.tar.gz" -C "$dest.tmp" --strip-components=1 2>/dev/null \
      || tar -xzf "$tmp/runtime.tar.gz" -C "$dest.tmp"
    cp "$tmp/t3" "$dest.tmp/t3"
  fi
  chmod 755 "$dest.tmp/t3"
  # Cloud-role pac-node (direct mode) ships with the runtime when the manifest lists it.
  local node_sha
  node_sha="$(jq -r '.assets["pac-node-linux-amd64"].sha256 // empty' "$manifest")"
  if [ -n "$node_sha" ]; then
    fetch "$base/pac-node-linux-amd64" "$tmp/pac-node" "$node_sha" || die "cannot download or verify pac-node"
    mkdir -p "$PAC_BIN"
    install -m 755 "$tmp/pac-node" "$PAC_BIN/pac-node"
    log "pac-node installed to $PAC_BIN/pac-node"
  fi
  rm -rf "$dest.tmp.old" "$tmp" "$manifest"
  [ -d "$dest" ] && mv "$dest" "$dest.tmp.old"
  mv "$dest.tmp" "$dest"
  rm -rf "$dest.tmp.old"
  ln -sfn "$dest/t3" /usr/local/bin/t3
  mkdir -p "$PAC_HOME/.t3"
  write_service_env "$dest" > "$PAC_HOME/.t3/service.env"
  chown -R "$PAC_USER:$PAC_USER" "$PAC_HOME/.t3"
  log "runtime $version installed to $dest"
}
if [ "$PAC_BOOTSTRAP_PHASE" = activate ]; then
  # Start the verified disk release. Normal heartbeats handle subsequent rollouts.
  dest="$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION"
  ln -sfn "$dest/t3" /usr/local/bin/t3
  mkdir -p "$PAC_T3_HOME"
  write_service_env "$dest" > "$PAC_T3_HOME/service.env"
  chown "$PAC_USER:$PAC_USER" "$PAC_T3_HOME" "$PAC_T3_HOME/service.env"
else
  install_runtime "$PAC_RUNTIME_VERSION"
fi
pin_runtime "$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION"
[ -x "$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/pac-cli/pac" ] && ln -sfn "$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/pac-cli/pac" /usr/local/bin/pac
[ -x "$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/pac-pacli/bin/pacli" ] && ln -sfn "$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/pac-pacli/bin/pacli" /usr/local/bin/pacli

# The runtime (user pac) reads its own copy: the public ingress (01 · 1.11) connects to the
# control plane with the same runtime token.
install -m 600 /dev/null /etc/pac/runtime.env
cat > /etc/pac/runtime.env <<EOF
PAC_CONTROL_PLANE_URL='$PAC_CONTROL_PLANE_URL'
PAC_SERVER_ID='$PAC_SERVER_ID'
PAC_RUNTIME_TOKEN='$PAC_REGISTRATION_TOKEN'
EOF
chmod 640 /etc/pac/runtime.env
chown root:"$PAC_USER" /etc/pac/runtime.env

# --- systemd user service ----------------------------------------------------
activation_healthy() {
  # Confirm the actual local endpoints. A running unit alone can still be
  # starting, serving another release, or advertising an obsolete SSH key.
  curl -q -fsS --noproxy '*' --max-time 2 --max-filesize 65536 -w '\n%{http_code}' \
    http://127.0.0.1:3773/pac/system/update-health 2>/dev/null |
    jq -es --arg version "$PAC_RUNTIME_VERSION" '
      length == 2 and .[1] == 200 and .[0].runtime == $version and .[0].dispatchPaused != true
    ' >/dev/null 2>&1 || return 1
  local key
  key=$(awk '$1 == "ssh-ed25519" {print $1" "$2}' /etc/ssh/ssh_host_ed25519_key.pub) || return 1
  [[ -n "$key" ]] && ssh-keyscan -T 3 -t ed25519 127.0.0.1 2>/dev/null |
    awk '{print $2" "$3}' | grep -Fxq "$key"
}
if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
  loginctl enable-linger "$PAC_USER" || true
  pac_uid="$(id -u "$PAC_USER")"
  if [ "$PAC_BOOTSTRAP_PHASE" = activate ]; then
    systemctl start "user@$pac_uid.service"
  fi
  runuser -u "$PAC_USER" -- env \
    XDG_RUNTIME_DIR="/run/user/$pac_uid" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$pac_uid/bus" \
    LD_LIBRARY_PATH="$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/lib" \
    /usr/local/bin/t3 service install || die "Could not install the ACO server as a service"
  log "Installed the ACO server as a service"
  portability_install="$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/pac-system/portability/install.sh"
  if [ "$PAC_USER" = pac ] && [ -f "$portability_install" ]; then
    runuser -u "$PAC_USER" -- env XDG_RUNTIME_DIR="/run/user/$pac_uid" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$pac_uid/bus" \
      bash "$portability_install" || log "ACO data transfer service unavailable"
  fi
  router_install="$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/pac-system/opentv-router/install.sh"
  if [ "$PAC_USER" = pac ] && [ -f "$router_install" ]; then
    runuser -u "$PAC_USER" -- env XDG_RUNTIME_DIR="/run/user/$pac_uid" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$pac_uid/bus" \
      bash "$router_install" || log "OpenTV Router unavailable"
  fi
  # A baked disk can precede the runtime archive that includes the CLI bridge.
  design_agents="$PAC_RUNTIME_ROOT/$PAC_RUNTIME_VERSION/pac-system/design-agents"
  if [ "$PAC_BOOTSTRAP_PHASE" = activate ] && [ ! -f "$design_agents/install.sh" ]; then
    design_agents=/opt/pac/design-agents
  fi
  if [ "$PAC_USER" = pac ] && [ -f "$design_agents/install.sh" ]; then
    runuser -u "$PAC_USER" -- env XDG_RUNTIME_DIR="/run/user/$pac_uid" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$pac_uid/bus" \
      bash "$design_agents/install.sh" || log "Open Design local agent service unavailable"
  fi
  if [ "$PAC_BOOTSTRAP_PHASE" = activate ]; then
    # Type=simple returns before ACO is listening. Never register a failed or stale service.
    deadline=$((SECONDS + 90))
    until activation_healthy; do
      [ "$SECONDS" -lt "$deadline" ] || die "ACO $PAC_RUNTIME_VERSION or SSH not ready"
      sleep 1
    done
  fi
  # pac-agent restarts the service whenever it is not on the runtime recorded here (pac-agent's
  # reconcile_service); a fresh install is.
  mkdir -p /var/lib/pac-agent
  printf '%s\n%s\n' "$PAC_RUNTIME_VERSION" "$PAC_PIN_DIR" > /var/lib/pac-agent/service-runtime
fi


# --- Control-plane agent: heartbeat + runtime upgrades -----------------------
mkdir -p "$PAC_BIN" /etc/pac
install -m 600 /dev/null /etc/pac/agent.env
cat > /etc/pac/agent.env <<EOF
PAC_CONTROL_PLANE_URL='$PAC_CONTROL_PLANE_URL'
PAC_SERVER_ID='$PAC_SERVER_ID'
PAC_REGISTRATION_TOKEN='$PAC_REGISTRATION_TOKEN'
EOF
chmod 600 /etc/pac/agent.env
if [ "${PAC_SKIP_FIREWALL:-0}" = "1" ]; then touch /etc/pac/skip-firewall; else rm -f /etc/pac/skip-firewall; fi
chown root:root /etc/pac/agent.env

cat > "$PAC_BIN/pac-storage-inventory" <<'PAC_STORAGE'
#!/usr/bin/python3
"""Account for allocated blocks on the ACO home volume without following links."""
import grp
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
from collections import defaultdict


def bucket(path, home, mount):
    if path == home:
        return "files", "~/"
    if path.startswith(home.rstrip("/") + "/"):
        name = path[len(home.rstrip("/")) + 1:].split("/", 1)[0]
        if name in {".t3", ".pac"}:
            category = "aco"
        elif name in {".cache", ".npm", ".pnpm-store"}:
            category = "cache"
        elif name in {".local", ".codex", ".claude", ".cursor", ".grok", ".cargo",
                      ".rustup", ".bun", ".nvm", ".sdkman", ".vscode-server"}:
            category = "development"
        else:
            category = "files"
        return category, "~/" + name

    parts = path.strip("/").split("/")
    depth = 3 if parts[:2] == ["var", "lib"] else 2 if parts[0] in {"var", "opt", "home", "srv"} else 1
    folder = "/" + "/".join(parts[:depth])
    if folder in {"/var/lib/docker", "/var/lib/containerd", "/var/lib/containers"}:
        return "containers", folder
    if folder in {"/opt/pac", "/var/lib/pac-agent", "/var/lib/pac-node"}:
        return "aco", folder
    if folder in {"/var/cache", "/var/tmp", "/tmp"}:
        return "cache", folder
    if parts[0] == "opt":
        return "apps", folder
    if parts[0] in {"home", "root", "srv", "mnt", "media"}:
        return "files", folder
    if parts[0] in {"etc", "usr", "lib", "lib64", "bin", "sbin", "boot", "var"}:
        return "system", folder
    relative = os.path.relpath(path, mount)
    return "paths", mount if relative == "." else os.path.join(mount, relative.split("/", 1)[0])


def inventory(home, mount, view, proc="/proc", logical_home=None):
    device = os.stat(home).st_dev
    logical_home = logical_home or home
    totals = defaultdict(int)
    links = set()
    skipped = 0

    def onerror(error):
        nonlocal skipped
        if not isinstance(error, FileNotFoundError):
            skipped += 1

    for physical, dirs, files, fd in os.fwalk(view, onerror=onerror):
        relative = os.path.relpath(physical, view)
        directory = mount if relative == "." else os.path.join(mount, relative)
        totals[bucket(directory, logical_home, mount)] += os.fstat(fd).st_blocks * 512
        # fwalk includes symlinks to directories in dirs, but does not visit them.
        for name in list(dirs):
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except OSError as error:
                onerror(error)
                dirs.remove(name)
                continue
            if info.st_dev != device:
                dirs.remove(name)
            elif not stat.S_ISDIR(info.st_mode):
                dirs.remove(name)
                files.append(name)
        for name in files:
            entry = os.path.join(directory, name)
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except OSError as error:
                onerror(error)
                continue
            if info.st_dev != device:
                continue
            if info.st_nlink > 1:
                if info.st_ino in links:
                    continue
                links.add(info.st_ino)
            totals[bucket(entry, logical_home, mount)] += info.st_blocks * 512

    # An unlinked file can be held by several descriptors in several processes.
    deleted = set()
    for pid in os.listdir(proc):
        if not pid.isdecimal():
            continue
        process = os.path.join(proc, pid)
        refs = [os.path.join(process, "exe")]
        for table in ("fd", "map_files"):
            base = os.path.join(process, table)
            try:
                refs.extend(os.path.join(base, ref) for ref in os.listdir(base))
            except OSError:
                continue
        for ref in refs:
            try:
                info = os.stat(ref)
            except OSError:
                continue
            if (stat.S_ISREG(info.st_mode) and info.st_dev == device and info.st_nlink == 0
                    and info.st_ino not in deleted):
                deleted.add(info.st_ino)
                totals["deleted", "PID " + pid] += info.st_blocks * 512
    groups = defaultdict(list)
    for (category, folder), size in totals.items():
        if size:
            key = (category, folder if category == "paths" else "")
            groups[key].append({"path": folder, "bytes": size})
    fs = os.statvfs(home)
    return {"device": str(device), "sampledAt": int(time.time() * 1000), "skipped": skipped,
            "totalBytes": fs.f_blocks * fs.f_frsize,
            "usedBytes": (fs.f_blocks - fs.f_bfree) * fs.f_frsize,
            "availableBytes": fs.f_bavail * fs.f_frsize,
            "groups": [{"category": category, "bytes": sum(f["bytes"] for f in folders),
                        "folders": sorted(folders, key=lambda f: -f["bytes"])[:8]}
                       for (category, _), folders in groups.items()]}


def main(home, destination):
    home = os.path.realpath(home)
    def unescape(field):
        return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), field)

    device = os.stat(home).st_dev
    dev_id = f"{os.major(device)}:{os.minor(device)}"
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as source:
        mounts = [(unescape(row[4]), unescape(row[3])) for line in source
                  if (row := line.split())[2] == dev_id]
    visible, subtree = max(((m, r) for m, r in mounts
                            if home == m or home.startswith(m.rstrip("/") + "/")),
                           key=lambda pair: len(pair[0]))
    mount = next((m for m, r in mounts if r == "/" and m == visible), None)
    if mount is None:
        mount = min((m for m, r in mounts if r == "/"), key=len, default=visible)
    whole = any(m == mount and r == "/" for m, r in mounts)
    logical_home = (os.path.normpath(os.path.join(mount, subtree.lstrip("/"), os.path.relpath(home, visible)))
                    if whole else home)
    # This unit has a private mount namespace. A nonrecursive bind reveals files
    # hidden under other mounts without counting container overlays or bind aliases.
    view = tempfile.mkdtemp(prefix="pac-storage-", dir="/run")
    try:
        subprocess.run(["/bin/mount", "--bind", mount, view], check=True)
        try:
            subprocess.run(["/bin/mount", "-o", "remount,bind,ro", view], check=True)
            report = inventory(home, mount, view, logical_home=logical_home)
            report["wholeVolume"] = whole
        finally:
            subprocess.run(["/bin/umount", view], check=True)
    finally:
        os.rmdir(view)
    with tempfile.NamedTemporaryFile(mode="w", dir=os.path.dirname(destination), delete=False) as output:
        try:
            json.dump(report, output)
            output.flush()
            os.fchmod(output.fileno(), 0o640)
            os.fchown(output.fileno(), -1, grp.getgrnam("pac").gr_gid)
            os.replace(output.name, destination)
        finally:
            if os.path.exists(output.name):
                os.unlink(output.name)


if __name__ == "__main__":
    main(*sys.argv[1:])
PAC_STORAGE
chmod 755 "$PAC_BIN/pac-storage-inventory"

cat > "$PAC_BIN/aco-updater" <<'AGENT'
#!/bin/bash
# ACO Updater (root, scheduled by systemd): heartbeat to the control plane, connection mode, policy and
# runtime upgrades. It keeps itself current: every runtime release carries this script,
# pac-connection and the agent's systemd units in pac-system/ (aco/release/build-runtime-release.sh),
# and each run installs them from the runtime /usr/local/bin/t3 points at. An upgrade therefore
# brings that release's agent, which then finishes the upgrade itself. Paths can be overridden for
# aco/image/test/pac-agent.test.sh.
set -euo pipefail
PAC_ETC="${PAC_ETC:-/etc/pac}"
PAC_OPT="${PAC_OPT:-/opt/pac}"
PAC_LOCAL_BIN="${PAC_LOCAL_BIN:-/usr/local/bin}"
PAC_HOME_DIR="${PAC_HOME_DIR:-/home/pac}"
PAC_UNIT_DIR="${PAC_UNIT_DIR:-/etc/systemd/system}"
PAC_AGENT_STATE="${PAC_AGENT_STATE:-/var/lib/pac-agent}"
PAC_NODE_STATE="${PAC_NODE_STATE:-/var/lib/pac-node}"
PAC_POLICY_DIR="${PAC_POLICY_DIR:-/etc/t3code}"
PAC_CGROUP_ROOT="${PAC_CGROUP_ROOT:-/sys/fs/cgroup}"
PAC_PROC_ROOT="${PAC_PROC_ROOT:-/proc}"
SYSTEMCTL="${PAC_SYSTEMCTL:-systemctl}"
. "$PAC_ETC/agent.env"
self="$PAC_OPT/bin/aco-updater"
runtime_base="$PAC_CONTROL_PLANE_URL/runtime"
marker="$PAC_AGENT_STATE/service-runtime"
log() { printf 'aco-updater: %s\n' "$*" >&2; }

# --- Release signatures ------------------------------------------------------------
# Every ACO release manifest is signed with an Ed25519 release key (aco/release/release-signing.sh,
# the format pac-node releases use): manifest.sig next to manifest.json is the base64 signature of
# its exact bytes. ACO_RELEASE_KEYS lists the trusted public keys (base64, space separated); the
# same line appears twice in this file (bootstrap and ACO Updater) and the release build refuses
# to sign with a key that is not in it. docs/release-distribution.md says how to set it up.
#   transition (default): a valid signature is required only when the release has one; an unsigned
#                         release is installed with a warning
#   strict:               an unsigned release is refused too
# Either way a signature that does not match any key is refused. PAC_ACO_SIGNATURES=strict in
# /etc/pac/agent.env switches one computer to strict; the default changes here once every release
# in use is signed.
ACO_RELEASE_KEYS="sKdGIvQTrvB7ZnGHJBz4uhahc6G/WIj3deSKbBR/+Sw="
ACO_SIGNATURES="${PAC_ACO_SIGNATURES:-transition}"
# Only an explicit 404 denotes a release published without a signature. Never
# resume this small file, follow a redirect, or use a partial response.
fetch_manifest_signature() {
  local code
  rm -f "$2" || return 1
  code="$(curl -sS --connect-timeout 10 --max-time 30 --max-filesize 4096 -o "$2" -w '%{http_code}' "$1")" || return 1
  case "$code" in
    200) [ -f "$2" ] ;;
    404) rm -f "$2" ;;
    *) return 1 ;;
  esac
}
# manifest_signature_ok <manifest> <signature file, may be missing> <version>: 0 to install.
manifest_signature_ok() {
  local manifest="$1" sig="$2" version="$3" key dir status=1
  [ "$ACO_SIGNATURES" = strict ] || ACO_SIGNATURES=transition
  if [ ! -e "$sig" ]; then
    if [ "$ACO_SIGNATURES" = strict ]; then log "refusing ACO $version: its manifest is not signed (strict mode)"; return 1; fi
    log "warning: ACO $version has no manifest signature; installing it (transition mode)"
    return 0
  fi
  # A 64-byte Ed25519 signature has 86 base64 digits and two padding bytes.
  if ! LC_ALL=C tr -d '[:space:]' < "$sig" | LC_ALL=C grep -aEx '[A-Za-z0-9+/]{85}[AQgw]==' >/dev/null; then
    log "refusing ACO $version: malformed manifest signature"
    return 1
  fi
  if [ -z "$ACO_RELEASE_KEYS" ] || ! command -v openssl >/dev/null 2>&1; then
    if [ "$ACO_SIGNATURES" = strict ]; then log "refusing ACO $version: no release key or openssl to check its signature"; return 1; fi
    log "warning: cannot check the signature of ACO $version (no release key or openssl); installing it (transition mode)"
    return 0
  fi
  dir="$(mktemp -d)"
  if tr -d '[:space:]' < "$sig" | openssl base64 -d -A > "$dir/sig" 2>/dev/null && [ "$(wc -c < "$dir/sig" | tr -d ' ')" = 64 ]; then
    for key in $ACO_RELEASE_KEYS; do
      printf '%s' "$key" | openssl base64 -d -A > "$dir/key" 2>/dev/null || continue
      [ "$(wc -c < "$dir/key" | tr -d ' ')" = 32 ] || continue
      { printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'; cat "$dir/key"; } > "$dir/key.der"
      if openssl pkeyutl -verify -pubin -inkey "$dir/key.der" -keyform DER -rawin -in "$manifest" -sigfile "$dir/sig" >/dev/null 2>&1; then
        status=0
        break
      fi
    done
  fi
  rm -rf "$dir"
  [ "$status" = 0 ] || log "refusing ACO $version: its manifest signature does not match any release key"
  return "$status"
}

as_pac() {
  local uid runtime_dir lib_dir=""
  uid="$(id -u pac)"
  if [ "${1:-}" != "" ] && [ -e "$1" ]; then
    runtime_dir="$(dirname "$(readlink -f "$1" 2>/dev/null || echo "$1")")"
    [ -d "$runtime_dir/lib" ] && lib_dir="$runtime_dir/lib"
  fi
  if [ -n "$lib_dir" ]; then
    runuser -u pac -- env XDG_RUNTIME_DIR="/run/user/$uid" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
      LD_LIBRARY_PATH="$lib_dir" "$@"
  else
    runuser -u pac -- env XDG_RUNTIME_DIR="/run/user/$uid" \
      DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" "$@"
  fi
}

# The PAC runtime version /usr/local/bin/t3 points at; empty when it is not a PAC runtime.
linked_runtime() {
  readlink -f "$PAC_LOCAL_BIN/t3" 2>/dev/null | sed -nE "s|^$PAC_OPT/runtime/([^/]+)/t3\$|\\1|p"
}

# The version the system shows (os-release and the login text) is the ACO release it runs. Only on
# computers that carry the ACO name (aco_brand in bootstrap.sh); any other system is left alone.
sync_os_version() {
  local file="${PAC_OS_RELEASE:-/usr/lib/os-release}" motd="${PAC_MOTD:-/etc/motd}" version
  version="$(linked_runtime)"
  [[ "$version" =~ ^[0-9]+([.][0-9]+)*$ ]] && grep -qx 'ID=aco' "$file" 2>/dev/null || return 0
  if ! grep -qxF "IMAGE_VERSION=\"$version\"" "$file"; then
    {
      printf 'PRETTY_NAME="ACO (AgentCloudOS) %s"\nVERSION="%s"\nVERSION_ID="%s"\nIMAGE_VERSION="%s"\n' \
        "$version" "$version" "$version" "$version"
      grep -vE '^(PRETTY_NAME|VERSION|VERSION_ID|IMAGE_VERSION)=' "$file"
    } > "$file.pac-new" && chmod 644 "$file.pac-new" && mv -f "$file.pac-new" "$file" || return 1
    log "the system now shows ACO $version"
  fi
  # A login text the user wrote stays.
  if grep -qE '^ACO \(AgentCloudOS\)( [0-9.]+)?$' "$motd" 2>/dev/null && [ "$(wc -l < "$motd")" -le 1 ]; then
    printf 'ACO (AgentCloudOS) %s\n' "$version" > "$motd"
  fi
}

# --- Self-update -----------------------------------------------------------------
# Install the files a runtime carries in pac-system/ when they differ. Each lands by a rename, so
# a running copy (this very script) keeps reading its old inode. Sets agent_updated=1 when
# pac-agent itself changed.
agent_updated=0
# The release whose updater is installed. Going back to an older release (the control plane names
# one) switches the runtime but keeps the newer updater and its unit: an older one lacks the fixes
# that came after it, and it would then run every later update.
updater_release_file="$PAC_AGENT_STATE/updater-release"
version_older() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n1)" = "$1" ]; }
older_updater() {
  local installed
  installed="$(cat "$updater_release_file" 2>/dev/null || true)"
  [ -n "$installed" ] && version_older "$1" "$installed"
}
# Keep the live SSH unit definitions intact until the actual switch. The caller
# coalesces daemon-reload with other changed units during first installation.
sync_transport_units() {
  local src="$1/pac-system/systemd" name
  for name in pac-node-cloud.service pac-relay-cloud.service; do
    if [ ! -s "$src/$name" ] || cmp -s "$src/$name" "$PAC_UNIT_DIR/$name"; then continue; fi
    mkdir -p "$PAC_AGENT_STATE" && touch "$PAC_AGENT_STATE/restart-$name" &&
      install -m 644 "$src/$name" "$PAC_UNIT_DIR/.$name.pac-new" &&
      mv -f "$PAC_UNIT_DIR/.$name.pac-new" "$PAC_UNIT_DIR/$name" || return 1
    units=1
  done
}
# One-time migration of the original ACO drop-in. Never rewrite local policies.
migrate_ssh_login() (
  local file="${PAC_ETC%/*}/ssh/sshd_config.d/10-pac.conf"
  local done_file="$PAC_AGENT_STATE/ssh-login-v1" old stage
  [ ! -e "$done_file" ] && [ -f "$file" ] && [ ! -L "$file" ] || return 0
  old=9be1e8b5d0610f5b6747ccdeb5876c9923ec776642ae12cacfac97261fa54a4e
  [ "$(sha256sum "$file" | cut -d' ' -f1)" = "$old" ] || return 0
  "$SYSTEMCTL" is-active --quiet ssh.service || return 0
  mkdir -p "$PAC_AGENT_STATE" || return 1
  stage=$(mktemp -d "${file%/*}/.pac-login.XXXXXX") || return 1
  trap 'rm -rf "$stage"' EXIT
  cp -p "$file" "$stage/original" || return 1
  [ "$(sha256sum "$stage/original" | cut -d' ' -f1)" = "$old" ] || return 1
  sed -e 's/^PermitRootLogin no$/PermitRootLogin yes/' -e 's/^AllowUsers pac$/AllowUsers pac root/' "$stage/original" > "$stage/new" || return 1
  cat >> "$stage/new" <<'SSH_ROOT' || return 1
# Scope passwords to root even if the provider enables them globally.
Match User root
    PasswordAuthentication yes
Match User pac
    AuthenticationMethods publickey
    PasswordAuthentication no
SSH_ROOT
  chmod 644 "$stage/new" || return 1
  cmp -s "$file" "$stage/original" || return 1
  mv "$stage/new" "$file" || return 1
  if sshd -t && check_ssh_login && "$SYSTEMCTL" reload ssh.service && "$SYSTEMCTL" is-active --quiet ssh.service; then
    touch "$done_file" || return 1
    log "updated ACO SSH login policy"
    return 0
  fi
  mv "$stage/original" "$file" || { trap - EXIT; log "restore SSH policy from $stage/original"; return 1; }
  "$SYSTEMCTL" reload ssh.service || log "could not reload restored SSH policy"
  return 1
)

check_ssh_login() {
  local user settings
  for user in root pac; do
    settings=$(sshd -T -C "user=$user,host=localhost,addr=127.0.0.1") || return 1
    grep -iqx "allowusers $user" <<<"$settings" || return 1
    if [ "$user" = root ]; then
      grep -iqx 'permitrootlogin yes' <<<"$settings" && grep -iqx 'passwordauthentication yes' <<<"$settings" &&
        grep -iqx 'authenticationmethods any' <<<"$settings" || return 1
    else
      grep -iqx 'passwordauthentication no' <<<"$settings" && grep -iqx 'authenticationmethods publickey' <<<"$settings" || return 1
    fi
  done
}

# The Agent computer's app store: its catalog, manager and the exact sudo rules for them. Only
# computers whose image has the manager. manager.py goes last, so an interrupted run starts over.
sync_desktop_apps() (
  local src="$1/pac-system/desktop-apps" dest="$PAC_OPT/desktop-apps" stage name changed=0
  local rules="${PAC_SUDOERS_DIR:-/etc/sudoers.d}/83-pac-desktop-apps"
  [ -s "$src/manager.py" ] && [ -s "$dest/manager.py" ] && [ ! -L "$dest" ] && [ -f "$rules" ] || return 0
  for name in portable.py settings.py manager.py; do
    [ -s "$src/$name" ] || return 1
    cmp -s "$src/$name" "$dest/$name" || changed=1
  done
  local pending="$dest/.shortcuts-pending"
  refresh_desktop_shortcuts() {
    if as_pac env HOME="$PAC_HOME_DIR" "$dest/settings.py" --sync; then
      rm -f "$pending"
    else
      log "could not refresh desktop shortcuts; will retry"
    fi
  }
  if [ "$changed" = 0 ]; then
    [ ! -f "$pending" ] || refresh_desktop_shortcuts
    return 0
  fi
  stage=$(mktemp -d "$dest/.pac-new.XXXXXX") || return 1
  trap 'rm -rf "$stage"; rm -f "$rules.pac-new"' EXIT
  install -m 644 "$src/portable.py" "$stage/" && install -m 755 "$src/settings.py" "$src/manager.py" "$stage/" || return 1
  python3 -I -c 'import ast, sys
for path in sys.argv[1:]: ast.parse(open(path, encoding="utf-8").read())' "$stage"/*.py || return 1
  python3 -I "$stage/manager.py" list > "$stage/catalog.json" || return 1
  jq -er --arg manager "$dest/manager.py" '
    if all(.[]; .id | test("^[a-z0-9]+$")) then . else error("invalid app id") end |
    .[] | select(.required | not) | .id as $id | ("install", "remove") |
    "pac ALL=(root) NOPASSWD: \($manager) \(.) \($id)"' "$stage/catalog.json" > "$rules.pac-new" || return 1
  [ -s "$rules.pac-new" ] && chmod 440 "$rules.pac-new" && visudo -cf "$rules.pac-new" >/dev/null || return 1
  # Persist the retry before replacing files, including across an interrupted update.
  touch "$pending" || return 1
  mv -f "$rules.pac-new" "$rules" || return 1
  for name in portable.py settings.py manager.py; do mv -f "$stage/$name" "$dest/$name" || return 1; done
  refresh_desktop_shortcuts
  log "updated the Agent computer app catalog"
)

sync_system_files() {
  local src="$1/pac-system" release f name units=0 watcher=0 network_unit=0 web_unit=0 desktop_route=0 keep_updater=0
  [ -d "$src" ] || return 0
  release="$(basename "$1")"
  if older_updater "$release"; then keep_updater=1; fi
  if [ -f "$src/portability/install.sh" ] && [ "$PAC_OPT" = /opt/pac ] && id pac >/dev/null 2>&1; then
    as_pac bash "$src/portability/install.sh" || log "ACO data transfer service unavailable"
  fi
  if [ -f "$src/opentv-router/install.sh" ] && [ "$PAC_OPT" = /opt/pac ] && id pac >/dev/null 2>&1; then
    as_pac bash "$src/opentv-router/install.sh" || log "OpenTV Router unavailable"
  fi
  if [ -f "$src/design-agents/install.sh" ] && [ "$PAC_OPT" = /opt/pac ] && id pac >/dev/null 2>&1; then
    as_pac bash "$src/design-agents/install.sh" || log "Open Design local agent service unavailable"
  fi
  for name in aco-updater pac-agent aco-data-snapshot pac-connection pac-network pac-web pac-storage-inventory mihomo aco-egress-ctl aco-desktop-route aco-desktop-ip; do
    f="$src/bin/$name"
    case "$name" in aco-updater | pac-agent | aco-data-snapshot) [ "$keep_updater" = 0 ] || continue ;; esac
    # Older releases only carry the compatibility binary. Keep their rollback path usable.
    if [ "$name" = aco-updater ] && [ ! -s "$f" ]; then f="$src/bin/pac-agent"; fi
    if [ ! -s "$f" ] || cmp -s "$f" "$PAC_OPT/bin/$name"; then continue; fi
    mkdir -p "$PAC_OPT/bin"
    if [ "$name" = aco-updater ]; then
      # An updater that cannot run would end every later update: never install one that does not
      # parse or that already failed to reach the control plane here (continue_with_new_agent).
      if ! bash -n "$f" 2>/dev/null; then log "the updater in runtime $(basename "$1") does not parse; keeping this one"; continue; fi
      if [ "$(sha256sum "$f" | cut -d' ' -f1)" = "$(cat "$PAC_AGENT_STATE/updater-broken" 2>/dev/null)" ]; then continue; fi
      if [ -s "$PAC_OPT/bin/$name" ]; then cp -p "$PAC_OPT/bin/$name" "$PAC_OPT/bin/.$name.previous.pac-new" && mv -f "$PAC_OPT/bin/.$name.previous.pac-new" "$PAC_OPT/bin/$name.previous"; fi
    fi
    install -m 755 "$f" "$PAC_OPT/bin/.$name.pac-new"
    mv -f "$PAC_OPT/bin/.$name.pac-new" "$PAC_OPT/bin/$name"
    log "installed $name from runtime $(basename "$1")"
    if [ "$name" = aco-updater ]; then agent_updated=1; fi
    if [ "$name" = pac-connection ]; then watcher=1; fi
    if [ "$name" = aco-desktop-route ]; then desktop_route=1; fi
  done
  # An older catalog could not remove apps a newer one installed.
  if [ "$keep_updater" = 0 ]; then sync_desktop_apps "$1" || log "could not update the Agent computer app catalog"; fi
  if [ ! -s "$marker" ]; then sync_transport_units "$1"; fi
  for name in pac-agent.service pac-agent.timer aco-egress.service pac-desktop-route.service pac-desktop-route.path pac-connection-watch.service pac-network.service pac-web.service; do
    f="$src/systemd/$name"
    case "$name" in pac-agent.service | pac-agent.timer) [ "$keep_updater" = 0 ] || continue ;; esac
    if [ ! -s "$f" ] || cmp -s "$f" "$PAC_UNIT_DIR/$name"; then continue; fi
    install -m 644 "$f" "$PAC_UNIT_DIR/.$name.pac-new"
    mv -f "$PAC_UNIT_DIR/.$name.pac-new" "$PAC_UNIT_DIR/$name"
    log "installed $name from runtime $(basename "$1")"
    units=1
    if [ "$name" = pac-connection-watch.service ]; then watcher=1; fi
    if [ "$name" = pac-network.service ]; then network_unit=1; fi
    if [ "$name" = pac-web.service ]; then web_unit=1; fi
    case "$name" in pac-desktop-route.*) desktop_route=1 ;; esac
  done
  if [ "$units" = 1 ]; then "$SYSTEMCTL" daemon-reload || return 1; fi
  # The path unit is idle until the local user explicitly requests desktop routing.
  if [ "$desktop_route" = 1 ] && [ -s "$src/systemd/pac-desktop-route.path" ] && [ -x "$PAC_OPT/bin/aco-desktop-route" ]; then
    "$SYSTEMCTL" enable --now pac-desktop-route.path || log "could not enable desktop proxy watcher"
    "$SYSTEMCTL" try-restart pac-desktop-route.service || log "could not refresh desktop proxy rules"
  fi
  if [ "$watcher" = 1 ] && [ -s "$src/systemd/pac-connection-watch.service" ]; then
    mkdir -p "$(dirname "$PAC_ETC")/nftables.d"
    "$SYSTEMCTL" enable pac-connection-watch.service && "$SYSTEMCTL" restart pac-connection-watch.service || log "could not start connection watcher"
  fi
  if [ "$network_unit" = 1 ]; then "$SYSTEMCTL" enable pac-network.service || log "could not enable pac-network"; fi
  if [ "$web_unit" = 1 ]; then "$SYSTEMCTL" enable pac-web.service || log "could not enable pac-web"; fi
  if [ "$keep_updater" = 1 ]; then
    log "runtime $release is older than the updater of $(cat "$updater_release_file"); keeping that updater"
  elif [ -s "$src/bin/aco-updater" ] || [ -s "$src/bin/pac-agent" ]; then
    mkdir -p "$PAC_AGENT_STATE" && printf '%s\n' "$release" > "$updater_release_file" || true
  fi
  return 0
}

# Type=simple returns before the service has bound its listener. Keep the
# requirements across updater runs so probation also covers SSH.
transport_check="$PAC_AGENT_STATE/transport-check"
connection_report() { timeout 5 "$PAC_OPT/bin/pac-connection" report 2>/dev/null || true; }
connection_mode() { jq -r '.appliedConnectionMode // empty' 2>/dev/null || true; }

# A ticket request can leave a healthy HTTPS socket behind even when the
# relay handshake failed. Match the WebSocket status to this service instance.
relay_connected() {
  local pid status
  pid="$("$SYSTEMCTL" show -p MainPID --value pac-relay-cloud.service)" || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  status="$("$SYSTEMCTL" show -p StatusText --value pac-relay-cloud.service)" || return 1
  [ "$status" = "PAC relay ready $pid" ]
}
transport_healthy() {
  local release="$1" tries="${2:-1}" route="" relay=0 attempt mode check_socket=0
  if [ "$(head -n1 "$transport_check" 2>/dev/null)" = "$release" ]; then
    route="$(sed -n 2p "$transport_check")"
    relay="$(sed -n 3p "$transport_check")"
  elif [ -x "$PAC_OPT/bin/pac-node" ] || [ -s "$PAC_ETC/ssh-allow-from" ] || [ -s "$PAC_ETC/tailnet.env" ]; then
    # Earlier updaters replaced the node and units before handing off,
    # without leaving a transport-check or a copy of the old binary.
    if [ -x "$PAC_OPT/bin/pac-node" ] && [ -s "$PAC_UNIT_DIR/pac-relay-cloud.service" ]; then relay=1; fi
    if [ -s "$PAC_ETC/ssh-allow-from" ]; then
      route=gateway
    elif [ -s "$PAC_ETC/tailnet.env" ]; then
      route=direct
    fi
  else
    return 0
  fi
  # A later policy change during probation may legitimately switch modes.
  if [ -s "$PAC_ETC/connection-state.json" ]; then
    mode="$(jq -r '.mode // empty' "$PAC_ETC/connection-state.json" 2>/dev/null || true)"
    case "$mode" in direct|gateway) route="$mode" ;; esac
  fi
  # Direct mode can leave the previous gateway's allow file behind.
  if [ "$route" != direct ] && [ "$(cat "$PAC_ETC/ssh-allow-from" 2>/dev/null)" = relay ]; then
    # A rollback can reinstall an older node without status notifications.
    # Its unit and applied gateway mode remain mandatory.
    relay=1
    if [ -z "$route" ]; then route=gateway; fi
    local help
    help="$(timeout 3 "${PAC_NODE_BIN:-$PAC_OPT/bin/pac-node}" relay-cloud --help 2>&1)" || return 1
    if [[ "$help" = *NOTIFY_SOCKET* ]]; then check_socket=1; fi
  fi
  for ((attempt=0; attempt<tries; attempt++)); do
    if { [ "$relay" != 1 ] || "$SYSTEMCTL" is-active --quiet pac-relay-cloud.service; } &&
       { [ -z "$route" ] || [ "$(connection_report | connection_mode)" = "$route" ]; } &&
       { [ "$check_socket" = 0 ] || relay_connected; }; then
      return 0
    fi
    sleep 1
  done
  log "ACO $release has not restored its SSH connection services"
  return 1
}

# Keep restart markers until both services are usable, including on rollback.
activate_transport() {
  local release="$1" previous="$2" bin="$PAC_OPT/bin/pac-node" staged="$PAC_OPT/bin/.pac-node-$1"
  local node="$PAC_AGENT_STATE/restart-pac-node-cloud.service" relay="$PAC_AGENT_STATE/restart-pac-relay-cloud.service"
  local units=0 route require_relay=0 restart_node=0
  sync_transport_units "$PAC_OPT/runtime/$release" || return 1
  if [ "$units" = 1 ]; then "$SYSTEMCTL" daemon-reload || return 1; fi
  # A switch can die after linking the live binary for rollback but before
  # replacing it. Remove only that redundant link, preserving the other
  # release's binary and any pending service restarts.
  if [ -x "$staged" ] && [ "$bin" -ef "$staged" ]; then
    rm -f "$staged" || return 1
  fi
  [ -x "$staged" ] || [ -f "$node" ] || [ -f "$relay" ] || return 0
  route="$(connection_report | connection_mode)"
  if [ -z "$route" ] && [ -s "$transport_check" ]; then route="$(sed -n 2p "$transport_check")"; fi
  if [ -x "$staged" ]; then
    if [ -x "$bin" ] && [ -n "$previous" ] && [ "$previous" != "$release" ]; then
      [ "$bin" -ef "$PAC_OPT/bin/.pac-node-$previous" ] || ln -f "$bin" "$PAC_OPT/bin/.pac-node-$previous" || return 1
    fi
    touch "$node" "$relay" && mv -f "$staged" "$bin" || return 1
  fi
  if [ -f "$node" ] && { "$SYSTEMCTL" is-enabled --quiet pac-node-cloud || "$SYSTEMCTL" is-active --quiet pac-node-cloud; }; then
    restart_node=1
    if [ -f "$PAC_ETC/tailnet.env" ]; then route=direct; fi
  fi
  if [ -f "$relay" ] && [ -x "$bin" ]; then require_relay=1; fi
  printf '%s\n%s\n%s\n' "$release" "$route" "$require_relay" > "$transport_check.tmp" &&
    mv -f "$transport_check.tmp" "$transport_check" || return 1
  if [ "$restart_node" = 1 ]; then "$SYSTEMCTL" restart pac-node-cloud || return 1; fi
  if [ -f "$relay" ]; then
    "$SYSTEMCTL" enable pac-relay-cloud.service && "$SYSTEMCTL" restart pac-relay-cloud.service || return 1
  fi
  transport_healthy "$release" "${PAC_TRANSPORT_TRIES:-20}" || return 1
  rm -f "$node" "$relay"
}

# Continue with the agent just installed (once): it may know steps this copy does not. It runs as a
# child, not by exec, so that one which dies before its heartbeat (updater_alive) is replaced by the
# copy it came from, and this copy finishes the run: the computer keeps reaching the control plane
# and gets the next, fixed release.
continue_with_new_agent() {
  if [ "$agent_updated" = 1 ] && [ -z "${PAC_AGENT_REEXEC:-}" ]; then
    local status=0 want
    log "continuing with the updated ACO Update Service"
    want="$(sha256sum "$self" | cut -d' ' -f1)"
    rm -f "$PAC_AGENT_STATE/updater-alive"
    # The child owns the progress file now; this copy must not remove it on exit.
    trap - EXIT
    env PAC_AGENT_REEXEC=1 "$self" || status=$?
    if [ "$(cat "$PAC_AGENT_STATE/updater-alive" 2>/dev/null)" = "$want" ]; then exit "$status"; fi
    log "the updated ACO Update Service stopped before its heartbeat (status $status); restoring the previous one"
    mkdir -p "$PAC_AGENT_STATE" && printf '%s\n' "$want" > "$PAC_AGENT_STATE/updater-broken"
    if [ -s "$self.previous" ]; then
      install -m 755 "$self.previous" "$self.pac-new" && mv -f "$self.pac-new" "$self"
    fi
    agent_updated=0
    if [ -n "${progress_target:-}" ]; then trap finish_update EXIT; fi
  fi
  return 0
}

# Written as soon as the heartbeat went out (answered or not), for the agent this one came from.
updater_alive() {
  mkdir -p "$PAC_AGENT_STATE" &&
    sha256sum "$self" | cut -d' ' -f1 > "$PAC_AGENT_STATE/updater-alive.tmp" &&
    mv -f "$PAC_AGENT_STATE/updater-alive.tmp" "$PAC_AGENT_STATE/updater-alive" || true
}

current="$(linked_runtime)"
if [ -n "$current" ]; then
  sync_system_files "$PAC_OPT/runtime/$current"
  continue_with_new_agent
  migrate_ssh_login || log "SSH login migration failed"
  sync_os_version || log "could not update the system version"
fi

# --- Today's sign-ins (设置 · 设备协同 · 网络连接) ---------------------------------
# The runtime (user pac) may read the sshd journal with exactly this command (JOURNAL_ARGS in
# aco/runtime/src/connection/logins.ts) and nothing else of the system journal. Written here
# rather than only at install, so computers set up before it get the rule with their next agent.
PAC_SUDOERS_DIR="${PAC_SUDOERS_DIR:-/etc/sudoers.d}"
ensure_agent_trigger_rule() {
  local systemctl_bin rule file="$PAC_SUDOERS_DIR/80-pac-agent"
  [ -d "$PAC_SUDOERS_DIR" ] && command -v visudo >/dev/null 2>&1 || return 0
  systemctl_bin="$(command -v systemctl || echo /usr/bin/systemctl)"
  # restart: the runtime ends a run that has hung (aco/runtime/src/maintenance/module.ts).
  rule="pac ALL=(root) NOPASSWD: $systemctl_bin start --no-block pac-agent.service, $systemctl_bin restart --no-block pac-agent.service"
  [ "$(cat "$file" 2>/dev/null)" = "$rule" ] && return 0
  printf '%s\n' "$rule" > "$file.pac-new" && chmod 440 "$file.pac-new" || return 0
  if visudo -cf "$file.pac-new" >/dev/null 2>&1; then mv -f "$file.pac-new" "$file"; else rm -f "$file.pac-new"; fi
  return 0
}
ensure_agent_trigger_rule || true
ensure_logins_rule() {
  local journalctl_bin rule file="$PAC_SUDOERS_DIR/81-pac-logins"
  [ -d "$PAC_SUDOERS_DIR" ] && command -v visudo >/dev/null 2>&1 || return 0
  journalctl_bin="$(command -v journalctl || echo /usr/bin/journalctl)"
  rule="pac ALL=(root) NOPASSWD: $journalctl_bin -u ssh.service -u sshd.service --since yesterday -o json --no-pager -q"
  [ "$(cat "$file" 2>/dev/null)" = "$rule" ] && return 0
  printf '%s\n' "$rule" > "$file.pac-new" && chmod 440 "$file.pac-new" || return 0
  if visudo -cf "$file.pac-new" >/dev/null 2>&1; then mv -f "$file.pac-new" "$file"; else rm -f "$file.pac-new"; fi
  return 0
}
ensure_logins_rule || true

# --- System egress (设置 · 能力与工作流 · 出口网卡) ------------------------------------
# The runtime may run aco-egress-ctl (installed above from pac-system/) as root and nothing else of
# the egress tunnel; the script checks every config with mihomo before it is used.
ensure_egress_rule() {
  local rule file="$PAC_SUDOERS_DIR/82-pac-egress"
  [ -d "$PAC_SUDOERS_DIR" ] && command -v visudo >/dev/null 2>&1 || return 0
  [ -x "$PAC_OPT/bin/aco-egress-ctl" ] || return 0
  rule="pac ALL=(root) NOPASSWD: $PAC_OPT/bin/aco-egress-ctl"
  [ "$(cat "$file" 2>/dev/null)" = "$rule" ] && return 0
  printf '%s\n' "$rule" > "$file.pac-new" && chmod 440 "$file.pac-new" || return 0
  if visudo -cf "$file.pac-new" >/dev/null 2>&1; then mv -f "$file.pac-new" "$file"; else rm -f "$file.pac-new"; fi
  return 0
}
ensure_egress_rule || true

# --- Memory and disk care (桌面 · 清理与优化) -------------------------------------
# earlyoom ends the biggest process before memory runs out, so sshd, pac-node and the runtime stay
# reachable; zram compresses part of the memory into swap; the journal gets a size cap; and a
# nearly full disk is cleaned here: dangling Docker images, Docker build cache, apt's package
# cache, old journal files. Never user files, never an app's container, image in use or data.
# Missing packages are tried at most once a day. The runtime reads the result
# (aco/runtime/src/system/memory.ts) from $PAC_CARE_STATE.
PAC_CARE_STATE="${PAC_CARE_STATE:-$PAC_AGENT_STATE/resource-care.json}"
PAC_JOURNALD_DIR="${PAC_JOURNALD_DIR:-/etc/systemd/journald.conf.d}"
PAC_EARLYOOM_DEFAULTS="${PAC_EARLYOOM_DEFAULTS:-/etc/default/earlyoom}"
PAC_ZRAM_DEFAULTS="${PAC_ZRAM_DEFAULTS:-/etc/default/zramswap}"
PAC_CARE_DISK_PERCENT="${PAC_CARE_DISK_PERCENT:-90}"
PAC_CARE_JOURNAL_MAX="${PAC_CARE_JOURNAL_MAX:-500M}"
# Written only when the content differs; prints "changed" when it wrote.
care_write() {
  [ "$(cat "$1" 2>/dev/null)" = "$2" ] && return 0
  mkdir -p "$(dirname "$1")" && printf '%s\n' "$2" > "$1.pac-new" && chmod 644 "$1.pac-new" && mv -f "$1.pac-new" "$1" && echo changed
}
care_install() {
  local stamp="$PAC_AGENT_STATE/${PAC_INSTALL_STAMP:-care-install}.day" today pkg missing=()
  for pkg in "$@"; do dpkg -s "$pkg" >/dev/null 2>&1 || missing+=("$pkg"); done
  [ "${#missing[@]}" -gt 0 ] || return 0
  today="$(date -u +%F)"
  [ "$(cat "$stamp" 2>/dev/null)" != "$today" ] || return 1
  mkdir -p "$PAC_AGENT_STATE" && echo "$today" > "$stamp"
  local apt=(env DEBIAN_FRONTEND=noninteractive timeout 600 apt-get install -y -q --no-install-recommends -o DPkg::Lock::Timeout=120)
  if "${apt[@]}" "${missing[@]}" >/dev/null 2>&1 \
    || { timeout 300 apt-get update -q >/dev/null 2>&1 && "${apt[@]}" "${missing[@]}" >/dev/null 2>&1; }; then
    log "installed ${missing[*]}"
  else
    log "could not install ${missing[*]}; trying again tomorrow"
    return 1
  fi
}
# The apt packages the release expects (pac-system/packages.txt, from APT_PACKAGES and
# APT_ALT_PACKAGES at the top of this script): a package added to bootstrap.sh reaches computers
# set up before it with their next release instead of only new installs. "a|b" installs the first
# apt offers when neither is there (t64 names differ between Debian 12 and Ubuntu 24.04). Tried
# at most once a day; package upgrades stay with the system's own updates.
ensure_system_packages() {
  local list="$PAC_OPT/runtime/$current/pac-system/packages.txt" line name want=()
  [ -n "$current" ] && [ -s "$list" ] || return 0
  while IFS= read -r line; do
    case "$line" in "" | "#"*) continue ;; esac
    if [[ "$line" == *"|"* ]]; then
      local found=""
      for name in ${line//|/ }; do dpkg -s "$name" >/dev/null 2>&1 && found=1 && break; done
      [ -n "$found" ] && continue
      for name in ${line//|/ }; do
        if apt-cache policy "$name" 2>/dev/null | grep -q 'Candidate: [0-9]'; then want+=("$name"); break; fi
      done
    else
      want+=("$line")
    fi
  done < "$list"
  [ "${#want[@]}" -gt 0 ] || return 0
  PAC_INSTALL_STAMP=system-packages care_install "${want[@]}"
}
# Prepare the host dependencies only where the VPS exposes KVM. The Android SDK
# and virtual device are installed separately when the user adds a simulator.
ensure_emulator_dependencies() {
  [ "$(uname -m)" = x86_64 ] && [ -c /dev/kvm ] || return 0
  # Debian 13 has no Java 17 package.
  local java=openjdk-17-jre-headless base=/usr/lib/os-release.debian
  # An ACO system keeps the base system's own os-release beside the one it shows.
  [ -f "$base" ] || base=/etc/os-release
  [ "$(. "$base" 2>/dev/null; echo "${ID:-}:${VERSION_ID:-}")" != debian:13 ] || java=openjdk-21-jre-headless
  PAC_INSTALL_STAMP=emulator-install care_install acl "$java" ffmpeg libgl1 libpulse0 || return 0

  # A per-user ACL applies immediately to the ACO server, including when its
  # systemd user manager is already running. Preserve the existing device owner
  # and group and reapply the ACL on future device events.
  local rule='SUBSYSTEM=="misc", KERNEL=="kvm", ACTION=="add|change", RUN+="/usr/bin/setfacl -m u:pac:rw $devnode"'
  if [ -n "$(care_write /etc/udev/rules.d/70-pac-kvm.rules "$rule")" ]; then
    udevadm control --reload-rules >/dev/null 2>&1 || true
  fi
  if ! getfacl -cp /dev/kvm | grep -Fxq 'user:pac:rw-'; then
    setfacl -m u:pac:rw /dev/kvm
  fi
}
care_memory() {
  local args
  # earlyoom: act at 5 % free memory (and 10 % free swap); never pick the processes that keep the
  # computer reachable or the runtime itself.
  if care_install earlyoom; then
    args='EARLYOOM_ARGS="-m 5 -s 10 -r 3600 --avoid ^(sshd|systemd|systemd-.*|pac-node|tailscaled|dockerd|containerd|t3)$"'
    if [ -n "$(care_write "$PAC_EARLYOOM_DEFAULTS" "$args")" ]; then "$SYSTEMCTL" restart earlyoom 2>/dev/null || true; fi
    "$SYSTEMCTL" is-enabled --quiet earlyoom 2>/dev/null || "$SYSTEMCTL" enable --now earlyoom 2>/dev/null || true
  fi
  # zram needs the host kernel: not inside a container.
  if ! systemd-detect-virt --container --quiet 2>/dev/null && care_install zram-tools; then
    if [ -n "$(care_write "$PAC_ZRAM_DEFAULTS" "$(printf 'ALGO=zstd\nPERCENT=50\nPRIORITY=100')")" ]; then
      "$SYSTEMCTL" restart zramswap 2>/dev/null || true
    fi
    "$SYSTEMCTL" is-enabled --quiet zramswap 2>/dev/null || "$SYSTEMCTL" enable --now zramswap 2>/dev/null || true
  fi
}
care_journal() {
  if [ -n "$(care_write "$PAC_JOURNALD_DIR/50-pac.conf" "$(printf '[Journal]\nSystemMaxUse=%s' "$PAC_CARE_JOURNAL_MAX")")" ]; then
    "$SYSTEMCTL" restart systemd-journald 2>/dev/null || true
  fi
}
# ext4 enforces the floor even between heartbeats. Never shrink a provider's reserve.
disk_floor=1073741824
reserve_system_disk() {
  local device info size blocks total target
  device="$(findmnt -rn -t ext4 -o SOURCE --mountpoint /)" || return 0
  [ -b "$device" ] || return 1
  info="$(LC_ALL=C tune2fs -l "$device")" || return 1
  size="$(awk '/^Block size:/ {print $3}' <<< "$info")"
  blocks="$(awk '/^Reserved block count:/ {print $4}' <<< "$info")"
  total="$(awk '/^Block count:/ {print $3}' <<< "$info")"
  [[ "$size" =~ ^[1-9][0-9]*$ && "$blocks" =~ ^[0-9]+$ && "$total" =~ ^[1-9][0-9]*$ ]] || return 1
  target=$(( (disk_floor + size - 1) / size ))
  [ "$blocks" -lt "$target" ] || return 0
  [ "$total" -gt "$target" ] || return 1
  tune2fs -r "$target" "$device" >&2
}
if [ "$PAC_OPT" = /opt/pac ] && [ "${PAC_CARE_SKIP:-0}" != 1 ] && [ "$(uname -s)" = Linux ] &&
   ! systemd-detect-virt --container --quiet 2>/dev/null; then
  reserve_system_disk || log "could not reserve 1 GiB on the system disk"
fi

care_free_bytes() { df -Pk "${1:-$PAC_HOME_DIR}" 2>/dev/null | awk 'NR==2 {printf "%.0f", $4 * 1024}'; }
# df's Available excludes reserved blocks. Count those towards the floor while
# retaining at least 256 MiB of ordinary space for the running service.
update_disk_budget() {
  df -Pk "$1" 2>/dev/null | awk -v floor="$disk_floor" -v minimum="${PAC_UPDATE_MIN_FREE_BYTES:-}" '
    NR==2 && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ && $4 ~ /^[0-9]+$/ {
      available = $4 * 1024
      reserve = floor - ($2 - $3 - $4) * 1024
      if (reserve < 268435456) reserve = 268435456
      if (minimum != "") reserve = minimum
      printf "%.0f %.0f\n", available, reserve
    }'
}
update_space() {
  local free reserve
  read -r free reserve < <(update_disk_budget "$1") || return 1
  [ "$free" -lt "$(( reserve + ${2:-0} ))" ] || return 0
  [ "${3:-}" != check ] || return 1
  # An early exit would otherwise skip the only cleanup at the end of the run.
  care_disk "$1" 5 || true
  read -r free reserve < <(update_disk_budget "$1") || return 1
  [ "$free" -ge "$(( reserve + ${2:-0} ))" ]
}
care_disk() {
  local percent before after freed tried="$PAC_AGENT_STATE/care-disk.at" now
  local path="${1:-$PAC_HOME_DIR}" limit="${2:-300}"
  [ "${PAC_CARE_SKIP:-0}" != 1 ] && [ "$(uname -s)" = Linux ] || return 0
  percent="$(df -Pk "$path" 2>/dev/null | awk 'NR==2 {gsub("%", "", $5); print $5}')"
  [ -n "$percent" ] && [ "$percent" -ge "$PAC_CARE_DISK_PERCENT" ] || return 0
  # At most once an hour while the disk stays full.
  now="$(date +%s)"
  [ $((now - $(cat "$tried" 2>/dev/null || echo 0))) -ge 3600 ] || return 0
  mkdir -p "$PAC_AGENT_STATE" && echo "$now" > "$tried"
  before="$(care_free_bytes "$path")"
  if command -v docker >/dev/null 2>&1; then
    timeout "$limit" docker image prune -f >/dev/null 2>&1 || true
    timeout "$limit" docker builder prune -f >/dev/null 2>&1 || true
  fi
  if command -v apt-get >/dev/null 2>&1; then timeout "$limit" apt-get clean >/dev/null 2>&1 || true; fi
  if command -v journalctl >/dev/null 2>&1; then timeout "$limit" journalctl --vacuum-size=200M >/dev/null 2>&1 || true; fi
  after="$(care_free_bytes "$path")"
  freed=$(( ${after:-0} - ${before:-0} ))
  [ "$freed" -gt 0 ] || freed=0
  jq -n --arg at "$(date -u +%FT%TZ)" --argjson freed "$freed" --argjson percent "$percent" \
    '{lastAutoClean: {at: $at, freedBytes: $freed, diskPercent: $percent}}' > "$PAC_CARE_STATE.tmp" \
    && chmod 644 "$PAC_CARE_STATE.tmp" && mv -f "$PAC_CARE_STATE.tmp" "$PAC_CARE_STATE"
  log "disk at $percent %: cleaned up, $freed bytes freed"
}
ensure_resource_care() {
  [ "${PAC_CARE_SKIP:-0}" = 1 ] && return 0
  [ "$(uname -s)" = Linux ] || return 0
  if command -v dpkg >/dev/null 2>&1; then
    care_memory || true
    ensure_system_packages || true
    ensure_emulator_dependencies || true
  fi
  care_journal || true
  # The inventory also covers root-owned container layers. Keep directory walks off
  # the heartbeat path and publish only completed snapshots to the unprivileged API.
  if [ -x "$PAC_OPT/bin/pac-storage-inventory" ] &&
     ! find "$PAC_AGENT_STATE/storage-inventory.json" -mmin -15 -print 2>/dev/null | grep -q .; then
    mkdir -p "$PAC_AGENT_STATE"
    systemd-run --quiet --collect --unit=pac-storage-inventory --property=PrivateMounts=yes --property=Nice=15 \
      --property=IOSchedulingClass=idle --property=RuntimeMaxSec=1800 \
      /usr/bin/python3 -I "$PAC_OPT/bin/pac-storage-inventory" "$PAC_HOME_DIR" \
      "$PAC_AGENT_STATE/storage-inventory.json" || true
  fi
  care_disk || true
}

# --- EverOS (ARCHITECTURE 09): isolated, hash-pinned engine, no model weights ---
everos_stamp() {
  sha256sum "$1/SHA256SUMS" | cut -d' ' -f1
}

everos_ready() {
  [ "${PAC_EVEROS_SKIP:-0}" = 1 ] && return 0
  local dir="$PAC_HOME_DIR/.local/share/aco-components/everos/$1"
  [[ "$1" =~ ^[0-9a-f]{64}$ ]] && [ -x "$dir/.venv/bin/python" ] && [ -s "$dir/bridge.py" ] &&
    [ "$(cat "$dir/.pac-ready" 2>/dev/null)" = "$1" ]
}

ensure_everos() {
  local bundle="$1" stamp="$2"
  [ -x "$PAC_HOME_DIR/.local/bin/uv" ] && [ -s "$bundle/install.sh" ] || return 1
  "$SYSTEMCTL" is-active --quiet pac-everos-setup.service && return 0
  systemd-run --quiet --collect --unit=pac-everos-setup --uid=pac --gid=pac \
    --setenv=HOME="$PAC_HOME_DIR" --property=Nice=10 --property=RuntimeMaxSec=1800 \
    -- /bin/bash "$bundle/install.sh" "$stamp" && log "preparing the verified EverOS build"
}

retire_legacy_memory() {
  # Only ACO-managed software after probation. Preserve the local ledger and
  # original data directory, including any standalone user transcripts.
  [ -s "$PAC_HOME_DIR/.config/mempalace/.pac-ready" ] || return 0
  as_pac env HOME="$PAC_HOME_DIR" bash -eu -c '
    for name in mempalace mempalace-mcp; do
      cmd="$HOME/.local/bin/$name"
      if [ -L "$cmd" ] && [[ "$(readlink "$cmd")" == *mempalace* ]]; then rm -f -- "$cmd"; fi
    done
    "$HOME/.local/bin/uv" tool uninstall mempalace >/dev/null 2>&1 || true
    rm -rf -- "$HOME/.local/share/aco-components/mempalace" \
      "$HOME/.cache/huggingface/hub/models--onnx-community--embeddinggemma-300m-ONNX" \
      "$HOME/.cache/huggingface/hub/.locks/models--onnx-community--embeddinggemma-300m-ONNX"
    rm -f -- "$HOME/.config/mempalace/.pac-ready"
  '
}

# --- Heartbeat, connection mode, policy ------------------------------------------
# Direct mode (ARCHITECTURE 01 · 1.5): pac-node joins the tailnet once; its
# node key stays in /var/lib/pac-node, so a join key is only asked for until then.
joined=false
[ -s "$PAC_NODE_STATE/tailscaled.state" ] && joined=true
net_joined=false
[ -s "$PAC_NODE_STATE/pacnet.json" ] && net_joined=true
# The mode this machine verifiably enforces right now (01 · 1.9 step 5); the App
# shows a mode as on only once the control plane has this confirmation.
applied="$("$PAC_OPT/bin/pac-connection" report 2>/dev/null || true)"

# A release whose service did not come up here (reconcile_service rolled it back). It is not tried
# again for PAC_FAILED_RETRY_SECONDS (6 h), unless the control plane names another release; the
# heartbeat reports it so the control plane can hold a rollout.
failed_file="$PAC_AGENT_STATE/failed-runtime"
failed_release() { head -n1 "$failed_file" 2>/dev/null || true; }
failed_recently() {
  local at
  [ -n "$1" ] && [ "$(failed_release)" = "$1" ] || return 1
  at="$(sed -n 2p "$failed_file" 2>/dev/null)"
  [[ "$at" =~ ^[0-9]+$ ]] && [ $(( $(date +%s) - at )) -lt "${PAC_FAILED_RETRY_SECONDS:-21600}" ]
}
# PAC 监控 CPU reading: busy share of all CPUs over PAC_CPU_SAMPLE_SECONDS (1 s) from
# $PAC_PROC_ROOT/stat (busy = total - idle - iowait) and the CPU count. Sampled once per run, in this
# shell (beat runs in a subshell), so the second heartbeat does not wait again. Each field falls
# back to null on its own; nothing here may stop the run.
cpu_json=""
cpu_sample() {
  [ -z "$cpu_json" ] || return 0
  local count percent first second
  count="$(grep -c '^cpu[0-9]' "$PAC_PROC_ROOT/stat" 2>/dev/null || true)"
  [[ "$count" =~ ^[1-9][0-9]*$ ]] || count="$(nproc 2>/dev/null || true)"
  [[ "$count" =~ ^[1-9][0-9]*$ ]] || count=null
  first="$(awk '$1 == "cpu" {print; exit}' "$PAC_PROC_ROOT/stat" 2>/dev/null || true)"
  sleep "${PAC_CPU_SAMPLE_SECONDS:-1}" 2>/dev/null || true
  second="$(awk '$1 == "cpu" {print; exit}' "$PAC_PROC_ROOT/stat" 2>/dev/null || true)"
  # Fields 2-9: user nice system idle iowait irq softirq steal (guest time is already in user/nice).
  percent="$(printf '%s\n%s\n' "$first" "$second" | awk '
    NF >= 6 { t = 0; for (i = 2; i <= 9 && i <= NF; i++) t += $i; total[NR] = t; idle[NR] = $5 + $6 }
    END { dt = total[2] - total[1]; if (dt > 0) { p = (dt - (idle[2] - idle[1])) * 100 / dt; if (p < 0) p = 0; if (p > 100) p = 100; printf "%.1f", p } }' 2>/dev/null || true)"
  [[ "$percent" =~ ^[0-9]+(\.[0-9])?$ ]] || percent=null
  cpu_json="$(jq -cn --argjson percent "$percent" --argjson count "$count" '{cpuPercent:$percent,cpuCount:$count}' 2>/dev/null || true)"
  [ -n "$cpu_json" ] || cpu_json='{"cpuPercent":null,"cpuCount":null}'
}
# Why the last install of a release did not finish (record_update_failure), reported with every
# heartbeat so the control plane sees computers that cannot install a release.
update_status="$PAC_AGENT_STATE/runtime-update.json"
update_busy() { curl -fsS --max-time 3 http://127.0.0.1:3773/pac/system/update-busy 2>/dev/null || true; }
update_requested() {
  [ -n "$1" ] && printf '%s' "$1" | jq -e --arg target "${2:-}" '
    type == "object" and (.requestedAt // "") != "" and
    ($target == "" or (.requestedTarget // "") == "" or .requestedTarget == $target)' >/dev/null 2>&1
}
# --- User-requested service recovery ------------------------------------------------
# Both a bootstrapped computer (t3code as pac) and the development container
# (pac-runtime as a system unit) can receive jobs even when the ACO server or SSH is down.
recovery_runtime_unit() {
  if [ -s "$PAC_UNIT_DIR/pac-runtime.service" ] &&
      { timeout 3 "$SYSTEMCTL" is-enabled --quiet pac-runtime.service ||
        timeout 3 "$SYSTEMCTL" is-active --quiet pac-runtime.service; }; then
    echo system
  elif [ -s "$marker" ] && [ "$(head -n1 "$marker")" = "$current" ] &&
      as_pac timeout 3 "$SYSTEMCTL" --user is-enabled --quiet t3code.service; then
    echo user
  else
    return 1
  fi
}
recovery_network_units() {
  # Never start a private node for a gateway computer or change the policy, credentials or firewall.
  if [ -s "$PAC_UNIT_DIR/pac-node-cloud.service" ] &&
      jq -e --arg expected "${1:-}" '.mode == "direct" and ($expected == "" or (.revision | tostring) == $expected)' \
        "$PAC_ETC/connection-state.json" >/dev/null 2>&1 &&
      timeout 3 "$SYSTEMCTL" is-enabled --quiet pac-node-cloud.service; then
    echo pac-node-cloud.service
  fi
  if [ -s "$PAC_UNIT_DIR/pac-relay-cloud.service" ] &&
      timeout 3 "$SYSTEMCTL" is-enabled --quiet pac-relay-cloud.service; then
    echo pac-relay-cloud.service
  fi
}
# Only offer password unlock on an enrolled factory installation. Root is on by
# default: an account that never had a password reports rootUnset and gets the
# website's in a one-time job. The owner unlocks any other one on the website. Never take a password or a
# username from a heartbeat: only the answer to the single-use claim may carry
# the root password the website shows. Local account files are never sent off-host.
root_password_locked() {
  [ "$PAC_ETC" = /etc/pac ] && [ -s "$PAC_ETC/image-version" ] &&
    [ "$EUID" -eq 0 ] && [ -x /usr/bin/passwd ] &&
    LC_ALL=C /usr/bin/passwd -S root | grep -q '^root L '
}
# As the factory disk leaves it ("!*", or "*" after a failed unlock), where root never had a password: an
# owner who later locks root or removes its password keeps it that way. The updater notes the first
# password it sees, whoever set it. Only the answer leaves the computer, never the field.
root_password_file="$PAC_AGENT_STATE/root-password-set"
root_password_unset() {
  [ ! -e "$root_password_file" ] && root_password_locked && grep -Eq '^root:!?[*]:' /etc/shadow
}
note_root_password() {
  [ "$PAC_ETC" = /etc/pac ] && [ -s "$PAC_ETC/image-version" ] && [ ! -e "$root_password_file" ] || return 0
  if grep -Eq '^root:!*[^!*:]' /etc/shadow; then touch "$root_password_file"; fi
}
root_password_usable() { LC_ALL=C /usr/bin/passwd -S root | grep -q '^root P '; }
unlock_root_password() {
  root_password_locked || return 1
  # A password the owner already had comes back unchanged.
  /usr/bin/passwd -u root </dev/null >/dev/null 2>&1 || true
  if root_password_usable; then return 0; fi
  # The factory disk locks an account that never had one ("!*"): unlocking leaves
  # "*", still no login. Set the password the website shows, never a default.
  [[ "${1:-}" =~ ^[[:graph:]]{8,128}$ ]] || return 1
  printf 'root:%s\n' "$1" | /usr/sbin/chpasswd >/dev/null 2>&1 && root_password_usable
}
recovery_profile() {
  local runtime=failed restart=false network=false unlock=false unset=false
  if printf '%s' "$1" | jq -se 'length == 1 and (.[0].busy | type == "boolean")' >/dev/null 2>&1; then runtime=ok; fi
  if recovery_runtime_unit >/dev/null 2>&1; then restart=true; fi
  if [ -n "$(recovery_network_units 2>/dev/null)" ]; then network=true; fi
  note_root_password 2>/dev/null || true
  if root_password_locked; then unlock=true; fi
  if root_password_unset; then unset=true; fi
  jq -cn --arg runtime "$runtime" --argjson restart "$restart" --argjson network "$network" --argjson unlock "$unlock" --argjson unset "$unset" \
    '{version:1,runtime:$runtime,actions:[(if $restart then "restart-runtime" else empty end),
      (if $network then "reset-network" else empty end),
      (if $unlock then "unlock-root" else empty end)]} + (if $unset then {rootUnset:true} else {} end)'
}
recovery_post() {
  local payload
  payload="$(jq -cn --arg serverId "$PAC_SERVER_ID" --arg operationId "$1" --arg action "$2" --arg state "$3" \
    '{serverId:$serverId,operationId:$operationId,action:$action,state:$state}
      + (if $action == "unlock-root" and $state == "running" then {acceptsRootPassword:true} else {} end)')" || return 1
  printf 'Authorization: Bearer %s\n' "$PAC_REGISTRATION_TOKEN" | curl -fsS --proto '=https' --connect-timeout 5 \
    --max-time 12 --max-filesize 8192 -X POST "$PAC_CONTROL_PLANE_URL/api/runtime/recovery" \
    -H @- -H 'Content-Type: application/json' -d "$payload" 2>/dev/null
}
recovery_receipt="$PAC_AGENT_STATE/recovery-receipt"
report_recovery_result() {
  local id action result server deadline
  [ -s "$recovery_receipt" ] || return 0
  read -r id action result server deadline < "$recovery_receipt" || return 1
  if [ "$server" != "$PAC_SERVER_ID" ] || ! [[ "$deadline" =~ ^[0-9]{1,12}$ ]] || [ "$(date +%s)" -ge "$deadline" ]; then
    rm -f "$recovery_receipt"
    return 0
  fi
  # A previous run may have lost the acknowledgement. Retry only the receipt, never the action.
  case "$result" in succeeded|failed) ;; *) return 1 ;; esac
  if recovery_post "$id" "$action" "$result" | jq -se 'length == 1 and .[0].accepted == true' >/dev/null 2>&1; then
    rm -f "$recovery_receipt"
  fi
}
restart_aco_service() {
  local unit before after attempt
  unit="$(recovery_runtime_unit)" || return 1
  before="$(update_busy)"
  if [ -n "$before" ]; then
    # Drain in-flight external writes before stopping a reachable service.
    if printf '%s' "$before" | jq -e '.dispatch | type == "object"' >/dev/null 2>&1; then
      hold_dispatch "$active" || return 1
      if ! wait_for_dispatch; then release_dispatch; return 1; fi
    else
      printf '%s' "$before" | jq -e '.busy == false' >/dev/null 2>&1 || return 1
    fi
  fi
  local restarted=0 healthy=0
  if [ "$unit" = system ]; then
    timeout 60 "$SYSTEMCTL" restart pac-runtime.service && restarted=1
  else
    as_pac timeout 60 "$SYSTEMCTL" --user restart t3code.service && restarted=1
  fi
  if [ "$restarted" = 1 ]; then
    for ((attempt=0; attempt<30; attempt++)); do
      after="$(update_busy)"
      if printf '%s' "$after" | jq -se 'length == 1 and (.[0].busy | type == "boolean")' >/dev/null 2>&1; then
        healthy=1
        break
      fi
      sleep 1
    done
  fi
  if [ "$dispatch_owned" = 1 ]; then release_dispatch || return 1; fi
  [ "$healthy" = 1 ]
}
restart_aco_network() (
  # Serialize with pac-connection's mode switch and re-read the local policy under its lock.
  exec 8>> "$PAC_ETC/connection.lock" || return 1
  flock -w 10 8 || return 1
  local units unit failed=0 expected
  expected="$(printf '%s' "$response" | jq -r 'select(.connectionMode == "direct") | .connectionRevision // empty')" || return 1
  units="$(recovery_network_units "${expected:-none}")" || return 1
  [ -n "$units" ] || return 1
  for unit in $units; do
    case "$unit" in pac-node-cloud.service|pac-relay-cloud.service) ;; *) return 1 ;; esac
    timeout 45 "$SYSTEMCTL" restart "$unit" && timeout 3 "$SYSTEMCTL" is-active --quiet "$unit" || failed=1
  done
  [ "$failed" = 0 ]
)
run_recovery() {
  local row id action until now answer sent password="" result=failed
  row="$(printf '%s' "$response" | jq -ser --arg machine "$PAC_SERVER_ID" '
    select(length == 1) | .[0].softRecovery
    | select(.serverId == $machine and (.operationId | type == "string" and length == 36 and
        test("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")))
    | select(.action == "restart-runtime" or .action == "reset-network" or .action == "unlock-root")
    | select(.expiresAt | type == "number" and . == floor and . > 0 and . < 9000000000000)
    | [.operationId,.action,.expiresAt] | @tsv' 2>/dev/null)" || return 1
  read -r id action until <<< "$row" || return 1
  now=$(($(date +%s) * 1000))
  [ "$until" -gt "$now" ] && [ "$until" -le $((now + 660000)) ] || return 1
  mkdir -p "$PAC_AGENT_STATE/recovery" || return 1
  sent="$PAC_AGENT_STATE/recovery/$id"
  [ ! -e "$sent" ] || return 1
  if [ "$action" = unlock-root ]; then
    root_password_locked || return 1
    # Nobody asked for this one, so it may only touch an account that never had a password.
    if printf '%s' "$response" | jq -e '.softRecovery.rootUnset == true' >/dev/null 2>&1; then root_password_unset || return 1; fi
  fi
  answer="$(recovery_post "$id" "$action" running)" || return 1
  printf '%s' "$answer" | jq -se --arg server "$PAC_SERVER_ID" --arg id "$id" --arg action "$action" '
    length == 1 and (.[0] | .accepted == true and .serverId == $server and .operationId == $id and .action == $action)' \
    >/dev/null 2>&1 || return 1
  # The claim is single-use at both ends. Survive crashes and replayed heartbeat bodies.
  [ "$until" -gt "$(($(date +%s) * 1000))" ] && mkdir "$sent" || return 1
  case "$action" in
    restart-runtime) restart_aco_service && result=succeeded ;;
    unlock-root)
      password="$(printf '%s' "$answer" | jq -r '.rootPassword | strings' 2>/dev/null || true)"
      if unlock_root_password "$password"; then result=succeeded; touch "$root_password_file" || true; fi ;;
    # The route check takes the same connection lock, so it must run outside the restart subshell.
    reset-network) restart_aco_network && transport_healthy "${active:-${current:-local}}" 8 && result=succeeded ;;
  esac
  log "recovery $action $result"
  if printf '%s %s %s %s %s\n' "$id" "$action" "$result" "$PAC_SERVER_ID" "$((now / 1000 + 600))" > "$recovery_receipt.tmp" &&
      mv -f "$recovery_receipt.tmp" "$recovery_receipt"; then
    report_recovery_result || true
  else
    recovery_post "$id" "$action" "$result" >/dev/null || true
  fi
  find "$PAC_AGENT_STATE/recovery" -mindepth 1 -maxdepth 1 -type d -mtime +1 -empty -delete 2>/dev/null || true
  return 0
}
# --- End service recovery ----------------------------------------------------------
beat() {
  # The release the service runs (the marker), which differs from the one t3 points at while a
  # downloaded release waits for the computer to be idle (switch_allowed).
  local reported_version="$current" active_version update_error update_req=false
  active_version="$(head -n1 "$marker" 2>/dev/null || true)"
  [ -z "$active_version" ] || reported_version="$active_version"
  update_error="$(jq -c 'select(type == "object")' "$update_status" 2>/dev/null || true)"
  [ -n "$update_error" ] || update_error=null
  local payload metrics network web recovery boot_id busy="${2-$(update_busy)}"
  if update_requested "$busy"; then update_req=true; fi
  recovery="$(recovery_profile "$busy" 2>/dev/null || true)"
  boot_id="$(head -n1 "$PAC_PROC_ROOT/sys/kernel/random/boot_id" 2>/dev/null || true)"
  [[ "$boot_id" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]] || boot_id=""
  # PAC 监控 (platform/control-plane/worker/monitoring.js): disk of /, memory, load, CPU.
  metrics="$(jq -cn \
    --argjson disk "$(df -B1 --output=size,used / 2>/dev/null | awk 'NR==2 {printf "[%.0f,%.0f]", $1, $2}')" \
    --argjson mem "$(awk '/^MemTotal:/ {t=$2*1024} /^MemAvailable:/ {a=$2*1024} END {printf "[%.0f,%.0f]", t, t-a}' /proc/meminfo 2>/dev/null)" \
    --argjson load "$(cut -d' ' -f1 /proc/loadavg 2>/dev/null)" \
    '{diskTotalBytes:$disk[0],diskUsedBytes:$disk[1],memTotalBytes:$mem[0],memUsedBytes:$mem[1],load1:$load}' 2>/dev/null || true)"
  [ -n "$metrics" ] || metrics=null
  # CPU (cpu_sample) is added on its own, so a failed reading leaves the rest of the metrics alone.
  metrics="$(jq -cn --argjson metrics "$metrics" --argjson cpu "${cpu_json:-null}" '($metrics // {}) + ($cpu // {})' 2>/dev/null || printf '%s' "$metrics")"
  # What pac-network last put on the interfaces (extra IPv4, private address, or why not).
  network="$("$PAC_OPT/bin/pac-network" report 2>/dev/null || true)"
  printf '%s' "$network" | jq -e . >/dev/null 2>&1 || network=null
  # What pac-web last did with the web address (host, ok, error, appDomains).
  web="$("$PAC_OPT/bin/pac-web" report 2>/dev/null || true)"
  printf '%s' "$web" | jq -e . >/dev/null 2>&1 || web=null
  payload="$(jq -cn --arg id "$PAC_SERVER_ID" --arg version "$reported_version" --argjson joined "$joined" --argjson netJoined "${net_joined:-false}" \
    --arg failed "$(failed_release)" --argjson report "${1:-null}" --argjson metrics "$metrics" --argjson network "${network:-null}" --argjson web "${web:-null}" \
    --argjson updateError "$update_error" --argjson updateRequested "$update_req" --argjson recovery "${recovery:-null}" --arg boot "$boot_id" \
    '($report // {}) + {serverId:$id,runtimeVersion:$version,failedRuntimeVersion:$failed,tailnetJoined:$joined,netJoined:$netJoined,metrics:$metrics,networkApplied:$network,updateError:$updateError,softRecovery:$recovery,bootId:$boot} + (if $web == null then {} else {webApplied:$web} end) + (if $updateRequested then {updateRequested:true} else {} end)')"
  printf 'Authorization: Bearer %s\n' "$PAC_REGISTRATION_TOKEN" | curl -fsS --connect-timeout 15 --max-time 30 \
    -X POST "$PAC_CONTROL_PLANE_URL/api/runtime/heartbeat" \
    -H @- -H 'Content-Type: application/json' -d "$payload" 2>/dev/null || true
}
cpu_sample || true
report_recovery_result || true
request="$(update_busy)"
requested_target="$(printf '%s' "$request" | jq -r 'select(.requestedAt) | .requestedTarget // empty' 2>/dev/null || true)"
valid_release() { [ "${#1}" -le 64 ] && [[ "$1" =~ ^[0-9]+([.][0-9]+)*$ ]]; }
valid_release "$requested_target" || requested_target=""
response="$(beat "$applied" "$request")"
updater_alive
# Unlocking root touches no service, so the owner never waits for an upgrade or rollback.
if printf '%s' "$response" | jq -e '.softRecovery.action == "unlock-root"' >/dev/null 2>&1; then run_recovery || true; fi
desired="$(printf '%s' "$response" | jq -r '.desiredRuntimeVersion // empty' 2>/dev/null || true)"
valid_release "$desired" || desired=""
printf '%s' "$response" | "$PAC_OPT/bin/pac-connection" apply || true
# Extra IPv4 addresses and the private network (Contabo add-ons) the control plane sent.
if [ -x "$PAC_OPT/bin/pac-network" ]; then printf '%s' "$response" | "$PAC_OPT/bin/pac-network" apply || true; fi
# 网页访问地址 (<name>.pac.computer): pac-web.service sets up Caddy and the 80/443 rules.
if [ -x "$PAC_OPT/bin/pac-web" ]; then printf '%s' "$response" | "$PAC_OPT/bin/pac-web" apply || true; fi
now_applied="$("$PAC_OPT/bin/pac-connection" report 2>/dev/null || true)"
if [ "$now_applied" != "$applied" ]; then
  [ -s "$PAC_NODE_STATE/tailscaled.state" ] && joined=true
net_joined=false
[ -s "$PAC_NODE_STATE/pacnet.json" ] && net_joined=true
  beat "$now_applied" > /dev/null
fi
policy_reload="$PAC_AGENT_STATE/policy-reload"
save_runtime_policy() {
  local cap wanted have
  # 权限与审批上限 (ARCHITECTURE 04 · 4.9): the App sets it in the control plane; pac-agent, as
  # root, writes it into the server's managed policy. The runtime reads the policy only at start, so a
  # change restarts it.
  # jq 1.6 can exit successfully for empty input. Only explicit null removes a cap.
  if cap="$(printf '%s' "$response" | jq -ser '
      select(length == 1) | .[0].policy | select(type == "object" and has("maxRuntimeMode")) |
      .maxRuntimeMode | if . == null then "" else select(type == "string" and length > 0) end
    ' 2>/dev/null)"; then
    case "$cap" in ""|approval-required|auto-accept-edits|auto|full-access) ;; *) return 0 ;; esac
    wanted="$(jq -cnS --arg cap "$cap" '{schemaVersion:1,organization:"PAC",limits:({connect:false,telemetry:false,updates:{mode:"off"}} + (if $cap == "" then {} else {maxRuntimeMode:$cap} end))}')"
    have="$(jq -cS . "$PAC_POLICY_DIR/policy.json" 2>/dev/null || true)"
    if [ "$wanted" != "$have" ]; then
      mkdir -p "$PAC_POLICY_DIR" "$PAC_AGENT_STATE"
      printf '%s\n' "$wanted" > "$PAC_POLICY_DIR/policy.json.tmp"
      chmod 644 "$PAC_POLICY_DIR/policy.json.tmp" && chown root:root "$PAC_POLICY_DIR/policy.json.tmp"
      touch "$policy_reload"
      mv "$PAC_POLICY_DIR/policy.json.tmp" "$PAC_POLICY_DIR/policy.json"
    fi
  fi
}

# Never restart an unapproved candidate, or start a server over a partial restore.
# Leave the flag for the next heartbeat if the service cannot reload yet.
reload_runtime_policy() {
  local serving="${1:-$active}" pin
  [ -f "$policy_reload" ] || return 0
  if [ -n "${1:-}" ]; then
    # During rollback even the marker may still name the failed release.
    pin="$(pin_dir_of "$PAC_OPT/runtime/$serving")" &&
      cmp -s "$PAC_OPT/runtime/$serving/t3" "$pin/t3" &&
      grep -Fqx "LD_LIBRARY_PATH=$PAC_OPT/runtime/$serving/lib" "$PAC_HOME_DIR/.t3/service.env" &&
      aco_healthy 1 "$serving" "$pin" || return 0
  fi
  if [ -n "$serving" ] && [ "$current" != "$serving" ]; then
    as_pac "$PAC_OPT/runtime/$serving/t3" service restart || return 1
  elif "$SYSTEMCTL" list-unit-files pac-runtime.service >/dev/null 2>&1 && "$SYSTEMCTL" is-enabled pac-runtime.service >/dev/null 2>&1; then
    "$SYSTEMCTL" restart pac-runtime.service || return 1
  else
    as_pac "$PAC_LOCAL_BIN/t3" service restart || return 1
  fi
  rm -f "$policy_reload"
}

# --- Runtime install -------------------------------------------------------------
# Download and verify a release, then switch /usr/local/bin/t3 (and pac, pac-node) to it. Three
# ways, the smallest download first (aco/release/build-runtime-release.sh makes all of them):
#   delta   only the files that changed since the runtime in use (manifest .deltas[<current>]);
#           everything else is a hard link to the current runtime, t3 itself comes as a patch
#   archive one zstd archive of the whole runtime (runtime-linux-x64.tar.zst)
#   legacy  runtime-linux-x64.tar.gz + t3-linux-x64, for releases and computers without zstd
# Every way ends with a checksum of each installed file (.pac-index), and a way that fails falls
# through to the next. Runs in a subshell so its temporary files go with it, whatever fails.

# What pac-agent does while it installs a release, for 实例概览 · 系统版本 and 一键更新 (the runtime
# reads it in aco/runtime/src/maintenance/module.ts): the phase and, while downloading, the
# bytes, total and speed, written about once a second. Only while progress_target names a release;
# the run that finishes (or gives up) removes it.
progress_file="$PAC_AGENT_STATE/runtime-update-progress.json"
progress_target=""
status_pending="$PAC_AGENT_STATE/runtime-update-pending.json"
# Local transitions survive the short-lived heartbeat and a server restart. This file is read by
# the ordinary pac user. Never include the heartbeat, command output, identifiers or environment.
update_history="$PAC_AGENT_STATE/runtime-history.jsonl"
remember_update() {
  local phase="$1" target="$2" at="$3" error="${4:-}" previous="${5:-}" entry last tmp
  valid_release "$target" || return 0
  valid_release "$previous" || previous=""
  case "$phase" in
    preparing|downloading|verifying|installing|backingUp|backupSaved|ready|restarting|starting|healthPassed|configPreserved|rollingBack|rolledBack|interrupted|done|failed) ;;
    *) return 0 ;;
  esac
  case "$error" in
    not_published|install_failed|start_failed|rollout_paused|retry_later|rollback_failed|disk_full|download_failed|verification_failed|preparation_failed|control_unavailable) ;;
    *) error="" ;;
  esac
  entry="$(jq -cn --arg at "$at" --arg phase "$phase" --arg target "$target" --arg previous "$previous" --arg error "$error" '
    {kind:"update",at:$at,phase:$phase,target:$target}
    + (if $previous == "" or $previous == $target then {} else {previous:$previous} end)
    + (if $error == "" then {} else {error:$error} end)')" || return 0
  mkdir -p "$PAC_AGENT_STATE" || return 0
  if [ -s "$update_history" ]; then
    last="$(tail -n 1 "$update_history" 2>/dev/null)" || return 0
    if [ "$phase" != failed ] && printf '%s' "$last" | jq -e --arg phase "$phase" --arg target "$target" '.phase==$phase and .target==$target' >/dev/null 2>&1; then return 0; fi
  fi
  tmp="$(mktemp "$PAC_AGENT_STATE/.history.XXXXXX")" || return 0
  { { [ ! -s "$update_history" ] || tail -n 255 "$update_history"; } && printf '%s\n' "$entry"; } >"$tmp" &&
    chmod 644 "$tmp" && mv -f "$tmp" "$update_history" || rm -f "$tmp"
}
update_time() {
  local stamp
  # uutils date 0.10 drops leading zeros with %3N (067.8 ms becomes 678 ms).
  # Read all nine digits and truncate for both progress and retry comparisons.
  stamp="$(date -u +%FT%T.%N 2>/dev/null || true)"
  if [[ "$stamp" =~ [.][0-9]{9}$ ]]; then printf '%sZ' "${stamp%??????}"
  else python3 -I -c 'from datetime import datetime,timezone;print(datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"))'; fi
}

iso_millis() {
  local stamp
  stamp="$(date -u -d "$1" +%s%N 2>/dev/null || true)"
  if [[ "$stamp" =~ ^[0-9]{10,}$ ]]; then printf '%s' "${stamp%??????}"; else printf '0'; fi
}

# A small independent report, including while the ACO server is down. Keep the latest undelivered
# terminal result for the next run. Older control planes may not support this endpoint.
send_status() {
  local payload
  payload="$(jq -cn --arg serverId "$PAC_SERVER_ID" --argjson status "$1" '{serverId:$serverId,status:$status}')" || return 1
  printf 'Authorization: Bearer %s\n' "$PAC_REGISTRATION_TOKEN" |
    curl -fsS --connect-timeout 1 --max-time 2 -X POST "$PAC_CONTROL_PLANE_URL/api/runtime/update-status" \
      -H @- -H 'Content-Type: application/json' -d "$payload" >/dev/null 2>&1 || return 1
  rm -f "$PAC_AGENT_STATE/status-unreachable"
}
terminal_status() {
  local report
  if [ -n "${3:-}" ]; then remember_update failed "$1" "$2" "$3" || true
  else remember_update done "$1" "$2" || true; fi
  report="$(jq -cn --arg target "$1" --arg at "$2" --arg error "${3:-}" '
    {target:$target,at:$at} + (if $error == "" then {phase:"done",percent:100} else {phase:"failed",error:$error} end)')" || return 0
  printf '%s\n' "$report" > "$status_pending.tmp" && mv -f "$status_pending.tmp" "$status_pending" || true
  send_status "$report" && rm -f "$status_pending" || true
}
iso_epoch() { if [ -n "$1" ]; then date -u -d "$1" +%s 2>/dev/null || echo 0; else echo 0; fi; }
if [ -s "$status_pending" ]; then
  # Never refresh an old result's timestamp. The account service accepts only the
  # last 15 minutes, and a delayed retry must not supersede a newer update.
  age=$(( $(date +%s) - $(iso_epoch "$(jq -r '.at // empty' "$status_pending" 2>/dev/null)") ))
  if [ "$age" -ge 900 ] || [ "$age" -lt -60 ] || send_status "$(cat "$status_pending")"; then rm -f "$status_pending"; fi
fi

# Transfer counters are local every second. Only send transitions and one sample per
# five seconds upstream. A failed upstream report must not block the next local write.
last_phase="" last_report=0 last_percent=0
# A normal idle wait also leaves a progress file. Only a missed EXIT trap means the
# preceding attempt stopped unexpectedly. Re-exec transfers ownership of the marker.
attempt_file="$PAC_AGENT_STATE/runtime-update-attempt"
if [ -s "$attempt_file" ] && [ -z "${PAC_AGENT_REEXEC:-}" ]; then
  unfinished="$(head -c 65 "$attempt_file" 2>/dev/null || true)"
  if valid_release "$unfinished"; then remember_update interrupted "$unfinished" "$(update_time)" || true; fi
  rm -f "$attempt_file" || true
fi
progress() {
  [ -n "$progress_target" ] || return 0
  local report now
  report="$(jq -cn --arg target "$progress_target" --arg phase "$1" --arg at "$(update_time)" \
      --arg transferred "${2:-}" --arg total "${3:-}" --arg speed "${4:-}" --argjson previous "$last_percent" '
      {preparing: 3, downloading: 8, verifying: 45, installing: 55, ready: 65, backingUp: 70,
       restarting: 85, starting: 95, rollingBack: 95} as $base
      | (if $phase == "downloading" and $transferred != "" and $total != "" and $total != "0"
         then 8 + (($transferred | tonumber) / ($total | tonumber) * 34 | if . > 34 then 34 else . end)
         else ($base[$phase] // 0) end | floor) as $percent
      | {target: $target, phase: $phase, at: $at, percent: ([$previous,$percent] | max)}
      + (if $transferred == "" then {} else {transferred: ($transferred | tonumber)} end)
      + (if $total == "" or $total == "0" then {} else {total: ($total | tonumber)} end)
      + (if $speed == "" then {} else {bytesPerSecond: ($speed | tonumber)} end)')" || return 0
  last_percent="$(printf '%s' "$report" | jq .percent)"
  mkdir -p "$PAC_AGENT_STATE" && printf '%s\n' "$report" > "$progress_file.tmp" &&
    chmod 644 "$progress_file.tmp" && mv -f "$progress_file.tmp" "$progress_file" || true
  now="$(date +%s)"
  if [ "$1" != "$last_phase" ]; then
    remember_update "$1" "$progress_target" "$(jq -r .at <<< "$report")" "" "${active:-}" || true
  fi
  if [ "$1" != "$last_phase" ] || [ $(( now - last_report )) -ge 5 ]; then
    last_phase="$1" last_report="$now"
    if [ "$1" = rollingBack ] || ! find "$PAC_AGENT_STATE/status-unreachable" -mmin -1 -print 2>/dev/null | grep -q .; then
      send_status "$report" || touch "$PAC_AGENT_STATE/status-unreachable" || true
    fi
  fi
}
file_size() { if [ -f "$1" ]; then wc -c < "$1" | tr -d ' '; else echo 0; fi; }

# A download that continues where a dropped connection stopped (the control plane answers Range
# requests) and gives up only on a transfer that stalls, not on a slow one. With a release being
# installed it reports its progress; $3=0 suppresses progress for small metadata files.
# $4 is the signed digest for a payload. Only payloads can switch to the Worker.
dl_done=0
dl_total=0
fetch() {
  local url="$1" out="$2" report="${3:-1}" sha="${4:-}" try status pid size last since now rate speed eff_total eff_size
  # Bytes are cumulative across all assets. A partial manifest cannot give a
  # total for the whole transfer. In particular, never report bytes > total.
  eff_total="$dl_total"
  for try in 1 2 3 4 5; do
    status=0
    if [ -n "$progress_target" ] && [ "$report" = 1 ]; then
      curl -fsSL -C - --connect-timeout 20 --speed-limit 2048 --speed-time 60 --max-time 7200 "$url" -o "$out" &
      pid=$!
      last="$(file_size "$out")" since="$(date +%s)" speed=0
      eff_size=$(( dl_done + last ))
      progress downloading "$eff_size" "$eff_total"
      while kill -0 "$pid" 2>/dev/null; do
        sleep 1
        size="$(file_size "$out")" now="$(date +%s)"
        if [ "$now" -gt "$since" ]; then
          rate=$(( (size - last) / (now - since) ))
          [ "$rate" -ge 0 ] || rate=0
          # Half the last second, half before: steady enough to read, quick to follow a change.
          if [ "$speed" -eq 0 ]; then speed=$rate; else speed=$(( (speed + rate) / 2 )); fi
          last=$size since=$now
        fi
        eff_size=$(( dl_done + size ))
        progress downloading "$eff_size" "$eff_total" "$speed"
      done
      wait "$pid" || status=$?
    else
      curl -fsSL -C - --connect-timeout 20 --speed-limit 2048 --speed-time 60 --max-time 7200 "$url" -o "$out" || status=$?
    fi
    case "$status" in
      0)
        if [ -z "$sha" ] || checked "$sha" "$out"; then return 0; fi
        rm -f "$out"
        [ "$try" = 1 ] || return 100 ;; # digest rejected after fallback
      33 | 36) [ "$try" = 1 ] && [ -n "$sha" ] || rm -f "$out" ;;
    esac
    # Retry immediately, resuming the same file through R2 without the CDN redirect.
    if [ "$try" = 1 ] && [ -n "$sha" ]; then url="$url?source=worker"; continue; fi
    [ "$status" != 22 ] || return 22
    sleep "${PAC_FETCH_PAUSE:-5}"
  done
  return 1
}
checked() { echo "$1  $2" | sha256sum --check --status; }

render_service_env() {
  printf 'PATH=%s/.local/bin:/opt/pac/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin\n' "$PAC_HOME_DIR"
  printf 'LD_LIBRARY_PATH=%s/lib\n' "$1"
  printf 'T3CODE_HOST=127.0.0.1\nT3CODE_PORT=3773\n'
  printf 'PAC_APPS_CATALOG_URL=%s/app-center/catalog.json\n' "${PAC_CONTROL_PLANE_URL%/}"
  if [ -s "$1/pac-system/everos/SHA256SUMS" ]; then
    printf 'PAC_EVEROS_DIR=%s/.local/share/aco-components/everos/%s\n' "$PAC_HOME_DIR" "$(everos_stamp "$1/pac-system/everos")"
  fi
  [ -x "$1/pac-cli/pac" ] && printf 'PAC_CLI_DIR=%s/pac-cli\n' "$1"
  [ -d "$1/pac-skills" ] && printf 'PAC_SKILLS_DIR=%s/pac-skills\n' "$1"
  [ -d "$1/pac-proto" ] && printf 'PAC_PROTO_DIR=%s/pac-proto\n' "$1"
  [ -d "$1/pac-desktop" ] && printf 'PAC_DESKTOP_ASSETS_DIR=%s/pac-desktop\n' "$1"
  [ -f "$PAC_ETC/runtime.local.env" ] && cat "$PAC_ETC/runtime.local.env"
  true
}

install_runtime() (
  set -euo pipefail
  version="$1"
  base="$runtime_base/$version"
  dest="$PAC_OPT/runtime/$version"
  old="$PAC_OPT/runtime/$current"
  mkdir -p "$PAC_OPT/runtime"
  # Downloads of this release survive a failed run (the next one continues them); those of any
  # other release, and the temporary folders of older updaters, go.
  tmp="$PAC_OPT/runtime/.dl-$version"
  for dir in "$PAC_OPT/runtime"/.dl.* "$PAC_OPT/runtime"/.dl-*; do
    if [ -e "$dir" ] && [ "$dir" != "$tmp" ]; then rm -rf "$dir"; fi
  done
  rm -rf "$dest.tmp" "$tmp/delta" "$tmp/want" "$tmp/have" "$tmp/new"
  update_space "$PAC_OPT/runtime" || exit 5
  mkdir -p "$tmp"
  # What is unpacked or fetched afresh goes with the run; the downloaded archives stay.
  trap 'rm -rf "$tmp/delta" "$tmp/want" "$tmp/have" "$tmp/new" "$tmp/manifest.json" "$tmp/manifest.sig"' EXIT
  manifest="$tmp/manifest.json"
  rm -f "$manifest" "$tmp/manifest.sig"
  # Exit 3: the control plane names a release that is not uploaded (see record_update_failure).
  fetch "$base/manifest.json" "$manifest" 0 || { status=$?; [ "$status" != 22 ] || exit 3; exit 6; }
  # Exit 4: the signature check refused the release (manifest_signature_ok says why).
  fetch_manifest_signature "$base/manifest.sig" "$tmp/manifest.sig" || exit 6
  manifest_signature_ok "$manifest" "$tmp/manifest.sig" "$version" || exit 4
  # A signed manifest of another release must not pass for this one (replay of an older release).
  named="$(jq -r '.version // empty' "$manifest" 2>/dev/null || true)"
  if [ -n "$named" ] && [ "$named" != "$version" ]; then log "refusing ACO $version: its manifest names $named"; exit 4; fi
  if [ -z "$named" ] && [ "$ACO_SIGNATURES" = strict ]; then log "refusing ACO $version: its manifest names no release (strict mode)"; exit 4; fi
  asset_sha() { jq -r --arg name "$1" '.assets[$name].sha256 // empty' "$manifest"; }
  # Releases built since 0.5.27 name each file's size, so the App can show a percentage.
  asset_size() { jq -r --arg name "$1" '.assets[$name].size // empty' "$manifest"; }
  jq -e '.assets | type == "object"' "$manifest" >/dev/null || exit 7
  node_sha="$(asset_sha pac-node-linux-amd64)"
  node_needs_dl=0
  node_size=0
  if [ -n "$node_sha" ] && ! checked "$node_sha" "$PAC_OPT/bin/pac-node" 2>/dev/null; then
    node_needs_dl=1
    node_size="$(asset_size pac-node-linux-amd64)"
    [[ "$node_size" =~ ^[0-9]+$ ]] || node_size=0
  fi
  plan_download() {
    local sum=0 needed=0 complete=1 size have
    dl_done=0
    dl_total=0
    if [ "$node_needs_dl" = 1 ]; then set -- "$@" "$node_size" "$tmp/pac-node"; fi
    while [ "$#" -gt 0 ]; do
      size="$1" have="$(file_size "$2")"
      shift 2
      if ! [[ "$size" =~ ^[0-9]+$ ]] || [ "$size" -eq 0 ]; then complete=0; continue; fi
      sum=$(( sum + size ))
      if [ "$size" -gt "$have" ]; then needed=$(( needed + size - have )); fi
    done
    if [ "$complete" = 1 ]; then dl_total="$sum"; fi
    update_space "$PAC_OPT/runtime" "$needed" || exit 5
  }
  failure=1
  index_ok() { [ -s "$dest.tmp/.pac-index" ] && (cd "$dest.tmp" && sha256sum --check --status < .pac-index); }
  # fetch_checked <url> <file> <sha256> [size]: the file with this checksum, kept from an earlier run
  # when it is already complete, continued when it is partial, fetched again when it is bad.
  fetch_checked() {
    local url="$1" out="$2" sha="$3" size="${4:-}" done_bytes
    [ -n "$sha" ] || return 1
    if [ -s "$out" ] && checked "$sha" "$out"; then
      done_bytes="${size:-$(file_size "$out")}"
      [[ "$done_bytes" =~ ^[0-9]+$ ]] || done_bytes=0
      dl_done=$(( dl_done + done_bytes ))
      if [ "${dl_total:-0}" -gt 0 ]; then progress downloading "$dl_done" "$dl_total"; fi
      return 0
    fi
    # Complete (or larger) but wrong: start over instead of asking for the bytes after its end.
    if [ -s "$out" ] && { [ -z "$size" ] || [ "$(file_size "$out")" -ge "$size" ]; }; then rm -f "$out"; fi
    fetch "$url" "$out" 1 "$sha" || {
      if [ "$?" = 100 ]; then failure=7; else failure=6; fi
      return 1
    }
    done_bytes="$(file_size "$out")"
    [[ "$done_bytes" =~ ^[0-9]+$ ]] || done_bytes=0
    dl_done=$(( dl_done + done_bytes ))
  }
  finish_download() {
    if [ "$node_needs_dl" = 1 ]; then
      fetch_checked "$base/pac-node-linux-amd64" "$tmp/pac-node" "$node_sha" "$(asset_size pac-node-linux-amd64)" || exit "$failure"
    fi
    progress verifying
    failure=1
  }

  from_delta() {
    local name sha f dsize
    [ -n "$current" ] && [ -x "$old/t3" ] || return 1
    name="$(jq -r --arg v "$current" '.deltas[$v].file // empty' "$manifest")"
    sha="$(jq -r --arg v "$current" '.deltas[$v].sha256 // empty' "$manifest")"
    [ -n "$name" ] && [ -n "$sha" ] || return 1
    case "$name" in *[!A-Za-z0-9._-]*) return 1 ;; esac
    dsize="$(jq -r --arg v "$current" '.deltas[$v].size // empty' "$manifest")"
    plan_download "$dsize" "$tmp/delta-from-$current.tar.zst"
    fetch_checked "$base/$name" "$tmp/delta-from-$current.tar.zst" "$sha" "$dsize" || return 1
    finish_download
    rm -rf "$tmp/delta"
    mkdir -p "$tmp/delta" && zstd -dqc "$tmp/delta-from-$current.tar.zst" | tar -xf - -C "$tmp/delta" || return 1
    [ -s "$tmp/delta/.pac-index" ] || return 1
    cp -al "$old" "$dest.tmp" 2>/dev/null || { rm -rf "$dest.tmp"; cp -a "$old" "$dest.tmp"; } || return 1
    # Remove what the release drops or replaces first: a new file must never be written through
    # a link into the runtime in use.
    sed -E 's/^[0-9a-f]{64} [ *]//' "$tmp/delta/.pac-index" | LC_ALL=C sort > "$tmp/want"
    (cd "$dest.tmp" && find . -type f | sed 's|^\./||' | LC_ALL=C sort) > "$tmp/have"
    : > "$tmp/new"
    if [ -d "$tmp/delta/files" ]; then (cd "$tmp/delta/files" && find . -type f | sed 's|^\./||') > "$tmp/new"; fi
    if [ -f "$tmp/delta/t3.patch" ]; then echo t3 >> "$tmp/new"; fi
    { LC_ALL=C comm -23 "$tmp/have" "$tmp/want"; cat "$tmp/new"; } | while IFS= read -r f; do rm -f -- "$dest.tmp/$f"; done
    if [ -d "$tmp/delta/files" ]; then cp -a "$tmp/delta/files/." "$dest.tmp/" || return 1; fi
    if [ -f "$tmp/delta/t3.patch" ]; then
      zstd -dq --long=31 --patch-from="$old/t3" "$tmp/delta/t3.patch" -o "$dest.tmp/t3" && chmod 755 "$dest.tmp/t3" || return 1
    fi
    cp "$tmp/delta/.pac-index" "$dest.tmp/.pac-index" && index_ok
  }

  from_archive() {
    local asize
    asize="$(asset_size runtime-linux-x64.tar.zst)"
    plan_download "$asize" "$tmp/runtime.tar.zst"
    fetch_checked "$base/runtime-linux-x64.tar.zst" "$tmp/runtime.tar.zst" "$(asset_sha runtime-linux-x64.tar.zst)" "$asize" || return 1
    finish_download
    mkdir -p "$dest.tmp" && zstd -dqc "$tmp/runtime.tar.zst" | tar -xf - -C "$dest.tmp" --strip-components=1 || return 1
    index_ok
  }

  from_legacy() {
    local exe_sha arc_sha arc_size exe_size
    exe_sha="$(asset_sha t3-linux-x64)"
    arc_sha="$(asset_sha runtime-linux-x64.tar.gz)"
    [ -n "$exe_sha" ] && [ -n "$arc_sha" ] || { log "manifest for $version lacks asset hashes"; return 1; }
    arc_size="$(asset_size runtime-linux-x64.tar.gz)"
    exe_size="$(asset_size t3-linux-x64)"
    plan_download "$arc_size" "$tmp/runtime.tar.gz" "$exe_size" "$tmp/t3"
    fetch_checked "$base/runtime-linux-x64.tar.gz" "$tmp/runtime.tar.gz" "$arc_sha" "$arc_size" || return 1
    fetch_checked "$base/t3-linux-x64" "$tmp/t3" "$exe_sha" "$exe_size" || return 1
    finish_download
    mkdir -p "$dest.tmp" || return 1
    tar -xzf "$tmp/runtime.tar.gz" -C "$dest.tmp" --strip-components=1 2>/dev/null \
      || tar -xzf "$tmp/runtime.tar.gz" -C "$dest.tmp" || return 1
    install -m 755 "$tmp/t3" "$dest.tmp/t3"
  }

  # Unpacking can fill the disk even when every compressed byte fits. Test
  # before removing the evidence or downloading another archive as fallback.
  discard_unpack() {
    if ! update_space "$PAC_OPT/runtime" 0 check; then
      rm -rf "$dest.tmp"
      care_disk "$PAC_OPT/runtime" 5 || true
      exit 5
    fi
    rm -rf "$dest.tmp"
  }
  how=""
  if [ -n "$(jq -r '.deltas // empty | keys[]?' "$manifest" 2>/dev/null)$(asset_sha runtime-linux-x64.tar.zst)" ]; then
    # Computers set up before zstd was part of the image get it here (tried once a day).
    command -v zstd >/dev/null 2>&1 || PAC_INSTALL_STAMP=zstd-install care_install zstd || true
    if command -v zstd >/dev/null 2>&1; then
      for way in from_delta from_archive; do
        if "$way"; then how="${way#from_}"; break; fi
        discard_unpack
      done
    fi
  fi
  if [ -z "$how" ]; then
    from_legacy || { discard_unpack; exit "$failure"; }
    how=legacy
  fi

  update_space "$PAC_OPT/runtime" || { rm -rf "$dest.tmp"; exit 5; }
  progress installing
  local fallback
  fallback="$(probation_fallback)"
  # The control plane may offer the fallback itself. It is an immutable,
  # already installed release: never unlink the only bootable rollback copy.
  if [ "$version" = "$fallback" ] && [ -x "$dest/t3" ]; then
    # Legacy archives omit the root index and deltas can leave empty folders.
    inventory() (
      cd "$1" || exit 1
      find . ! -type d ! -path ./.pac-index -printf '%y %p %l\0' | LC_ALL=C sort -z || exit 1
      find . -type f ! -path ./.pac-index -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum
    )
    if ! inventory "$dest" > "$tmp/have" || ! inventory "$dest.tmp" > "$tmp/want" ||
        ! cmp -s "$tmp/have" "$tmp/want"; then
      rm -rf "$dest.tmp"
      exit 7
    fi
    rm -rf "$dest.tmp"
  else
    rm -rf "$dest"
    mv "$dest.tmp" "$dest"
  fi
  # Do not change either live SSH path during preinstallation, even on updater handoff.
  mkdir -p "$PAC_OPT/bin"
  if [ "$node_needs_dl" = 1 ]; then
    install -m 755 "$tmp/pac-node" "$PAC_OPT/bin/.pac-node-$version.tmp"
    mv -f "$PAC_OPT/bin/.pac-node-$version.tmp" "$PAC_OPT/bin/.pac-node-$version"
  elif [ "$version" != "$fallback" ]; then
    rm -f "$PAC_OPT/bin/.pac-node-$version"
  fi
  rm -rf "$tmp"
  ln -sfn "$dest/t3" "$PAC_LOCAL_BIN/t3"
  if [ -x "$dest/pac-cli/pac" ]; then ln -sfn "$dest/pac-cli/pac" "$PAC_LOCAL_BIN/pac"; fi
  if [ -x "$dest/pac-pacli/bin/pacli" ]; then ln -sfn "$dest/pac-pacli/bin/pacli" "$PAC_LOCAL_BIN/pacli"; fi
  # The running service keeps its environment until it switches to this release (reconcile_service
  # applies this one then): the switch may wait for an idle computer, and the wheels may still build.
  local service_env="$PAC_AGENT_STATE/service-env-$version" applied_version staged
  mkdir -p "$PAC_AGENT_STATE"
  (umask 077; render_service_env "$dest" > "$service_env")
  applied_version="$(head -n1 "$marker" 2>/dev/null || true)"
  # Environments staged for releases that were never switched to.
  for staged in "$PAC_AGENT_STATE"/service-env-*; do
    [ -e "$staged" ] || continue
    case "${staged##*/service-env-}" in
      "$version" | "$version".* | "$applied_version" | "$applied_version".*) ;;
      *) rm -f "$staged" ;;
    esac
  done
  # A staged third release must not evict the serving release's rollback files.
  for dir in "$PAC_OPT/runtime"/*/; do
    name="$(basename "$dir")"
    if [ "$name" != "$version" ] && [ "$name" != "$current" ] &&
        [ "$name" != "$applied_version" ] && [ "$name" != "$fallback" ]; then
      rm -rf "$dir"
      rm -f "$PAC_OPT/bin/.pac-node-$name"
    fi
  done
  log "runtime $version installed ($how)"
)

# --- ACO server --------------------------------------------------------------------
# The boot service runs the runtime pinned under ~/.t3/runtime/versions/<CLI version>/ (and fetches
# the upstream build when that folder is missing).
pin_dir_of() {
  local version
  version="$(LD_LIBRARY_PATH="$1/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$1/t3" --version | sed -E 's/.*v([^[:space:]]+)[[:space:]]*$/\1/')"
  [ -n "$version" ] || return 1
  printf '%s/.t3/runtime/versions/%s\n' "$PAC_HOME_DIR" "$version"
}

pin_runtime() {
  local src="$1" dir="$2"
  # A versioned pin may still be in place on rollback. Avoid needing space
  # for yet another copy of the old release just to start it again.
  if [ -f "$dir/.install-complete" ] && cmp -s "$src/t3" "$dir/t3"; then return 0; fi
  mkdir -p "$(dirname "$dir")" &&
    rm -rf "$dir.pac-new" &&
    cp -a "$src/." "$dir.pac-new" &&
    basename "$dir" > "$dir.pac-new/.install-complete" &&
    chown -R pac:pac "$dir.pac-new" &&
    rm -rf "$dir" &&
    mv "$dir.pac-new" "$dir"
}

# Restarting the unit replaces its main executable. The launcher may legitimately
# choose another serve child from service-state.json on every start.
service_stale() {
  local pin_dir="$1" pid exe
  pid="$(as_pac "$SYSTEMCTL" --user show t3code.service -p MainPID --value 2>/dev/null || true)"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  exe="$(readlink "$PAC_PROC_ROOT/$pid/exe" 2>/dev/null || true)"
  case "$exe" in
    "$pin_dir/t3") return 1 ;;
    */.t3/runtime/versions/*/t3 | */.t3/runtime/versions/*/t3" (deleted)") return 0 ;;
    *) return 1 ;;
  esac
}

# A changed CLI version or service unit is already started by service install. For a new ACO
# build with the same CLI version it can be a no-op. Check the actual launcher PID.
start_service() {
  local exe="$1" before after
  shift
  before="$(as_pac "$SYSTEMCTL" --user show t3code.service -p MainPID --value 2>/dev/null || true)"
  as_pac "$exe" service install "$@" || return 1
  after="$(as_pac "$SYSTEMCTL" --user show t3code.service -p MainPID --value 2>/dev/null || true)"
  if [[ "$after" =~ ^[1-9][0-9]*$ ]] && [ "$after" != "$before" ]; then return 0; fi
  as_pac "$exe" service restart
}

# A pre-App-Center agent writes service.env before handing off to this release. A
# delta may leave empty pac-apps directories where the old agent expects a catalog.
ensure_app_catalog_env() {
  local dest="$1" file="$PAC_HOME_DIR/.t3/service.env"
  [ -f "$file" ] && [ ! -f "$dest/pac-apps/catalog/collections.json" ] || return 0
  grep -q '^PAC_APPS_CATALOG_URL=.' "$file" && return 0
  if grep -q '^PAC_APPS_CATALOG_DIR=.' "$file" && ! grep -Fqx "PAC_APPS_CATALOG_DIR=$dest/pac-apps" "$file"; then
    return 0
  fi
  as_pac sh -c 'printf "\nPAC_APPS_CATALOG_URL=%s\n" "$2" >> "$1"' sh "$file" "${PAC_CONTROL_PLANE_URL%/}/app-center/catalog.json"
  # Even if this version is already pinned, restart once to load the added setting.
  rm -f "$marker"
}

apply_service_env() {
  as_pac sh -c 'umask 077; cat > "$1.aco-new" && mv -f "$1.aco-new" "$1"' sh "$PAC_HOME_DIR/.t3/service.env" < "$1"
}

# The previous updater hands off only after it has overwritten service.env. Recover the
# last applied release’s managed environment before preparing components or restarting the ACO server.
recover_legacy_handoff() {
  local previous previous_dir active_env pending_env
  [ -n "$current" ] || return 0
  previous="$(head -n1 "$marker" 2>/dev/null || true)"
  [ -n "$previous" ] && [ "$previous" != "$current" ] || return 0
  previous_dir="$PAC_OPT/runtime/$previous"
  [ -x "$previous_dir/t3" ] || return 0
  active_env="$PAC_HOME_DIR/.t3/service.env"
  pending_env="$PAC_AGENT_STATE/service-env-$current"
  if [ ! -f "$pending_env" ]; then
    grep -Fqx "LD_LIBRARY_PATH=$PAC_OPT/runtime/$current/lib" "$active_env" || return 0
    (umask 077; as_pac cat "$active_env" > "$pending_env.tmp") || return 1
    (umask 077; render_service_env "$previous_dir" > "$pending_env.previous.tmp") || return 1
    mv -f "$pending_env.previous.tmp" "$pending_env.previous" || return 1
    touch "$pending_env.handoff" || return 1
    mv -f "$pending_env.tmp" "$pending_env" || return 1
  fi
  # A modern switch can also die after replacing service.env, before the
  # process changes. The old process may still answer every health probe.
  if [ -f "$pending_env.handoff" ] ||
      { [ -f "$pending_env.previous" ] && cmp -s "$pending_env" "$active_env"; }; then
    apply_service_env "$pending_env.previous" || return 1
    rm -f "$pending_env.handoff"
  fi
}

# A bad node from a legacy preinstall can strand an otherwise healthy, busy
# server. Repair only the transport here, without restarting that server.
check_handoff_transport() {
  local candidate="$current" fallback="$PAC_OPT/bin/.pac-node-$active" error=rollback_failed
  valid_release "$active" && valid_release "$candidate" && [ "$active" != "$candidate" ] || return 0
  [ ! -e "$PAC_OPT/runtime/$active/pac-system/bin/aco-data-snapshot" ] &&
    [ -x "$PAC_OPT/bin/pac-node" ] && [ ! -x "$PAC_OPT/bin/.pac-node-$candidate" ] || return 0
  transport_healthy "$candidate" "${PAC_TRANSPORT_TRIES:-20}" && return 0
  progress_target="$candidate"
  progress rollingBack
  if [ -f "$fallback" ] && [ -O "$fallback" ] && [ -x "$fallback" ] && [ ! -L "$fallback" ] &&
      [ ! "$fallback" -ef "$PAC_OPT/bin/pac-node" ] &&
      activate_transport "$active" "$candidate" && transport_healthy "$active"; then
    error=start_failed
  else
    log "cannot confirm the previous node after the legacy updater replaced it"
  fi
  printf '%s\n%s\n%s\n0\n' "$candidate" "$(date +%s)" "$active" > "$failed_file.tmp" &&
    mv -f "$failed_file.tmp" "$failed_file" || return 1
  discard_staged "$active" || error=rollback_failed
  record_update_failure "$candidate" "$error" legacy_transport
  beat "$(connection_report)" > /dev/null || true
  return 1
}

# Before repairing an interrupted switch the pin and service.env may already
# belong to the candidate. /proc still exposes the original executable, even
# after unlink. The launcher passes service.env only to its serve child.
legacy_process_matches() {
  local pid="$1" release="$2" proc="$PAC_PROC_ROOT/$1" child
  cmp -s "$PAC_OPT/runtime/$release/t3" "$proc/exe" || return 1
  for child in $(cat "$proc/task/$pid/children" 2>/dev/null); do
    [[ "$child" =~ ^[1-9][0-9]*$ ]] && [ "$proc/exe" -ef "$PAC_PROC_ROOT/$child/exe" ] &&
      grep -zFqx serve "$PAC_PROC_ROOT/$child/cmdline" 2>/dev/null &&
      grep -zFqx "LD_LIBRARY_PATH=$PAC_OPT/runtime/$release/lib" "$PAC_PROC_ROOT/$child/environ" 2>/dev/null && return 0
  done
  return 1
}

# Only rollback to a release predating update-health can use this fallback.
# Require an actual 404 and independently verify the pinned launcher and the
# running server descriptor. A timeout, critical failure or wrong version must fail.
legacy_healthy() {
  local expected="$1" pin="$2" pid code
  code="$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:3773/pac/system/update-health 2>/dev/null)" || return 1
  [ "$code" = 404 ] || return 1
  pid="$(as_pac "$SYSTEMCTL" --user show t3code.service -p MainPID --value 2>/dev/null)" || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  if [ "${3:-}" = before-repair ]; then
    case "$(readlink "$PAC_PROC_ROOT/$pid/exe")" in
      "$pin/t3"|"$pin/t3 (deleted)") legacy_process_matches "$pid" "$expected" || return 1 ;;
      *) return 1 ;;
    esac
  else
    [ "$(readlink "$PAC_PROC_ROOT/$pid/exe")" = "$pin/t3" ] &&
      cmp -s "$PAC_OPT/runtime/$expected/t3" "$pin/t3" &&
      grep -Fqx "LD_LIBRARY_PATH=$PAC_OPT/runtime/$expected/lib" "$PAC_HOME_DIR/.t3/service.env" || return 1
  fi
  curl -fsS --max-time 2 http://127.0.0.1:3773/.well-known/t3/environment 2>/dev/null |
    jq -se --arg v "${pin##*/}" 'length == 1 and .[0].serverVersion == $v' >/dev/null 2>&1 &&
    [ "$pid" = "$(as_pac "$SYSTEMCTL" --user show t3code.service -p MainPID --value 2>/dev/null)" ]
}
aco_healthy() {
  local attempt tries="${1:-30}" expected="${2:-$current}" legacy_pin="" held=false
  if [ -n "${3:-}" ] && valid_release "$expected" && version_older "$expected" 0.5.19; then legacy_pin="$3"; fi
  if [ -e "$dispatch_hold" ] && [ -e "$PAC_OPT/runtime/$expected/pac-system/bin/aco-data-snapshot" ]; then
    held=true
  fi
  for ((attempt=0; attempt<tries; attempt++)); do
    if curl -fsS --max-time 2 http://127.0.0.1:3773/pac/system/update-health 2>/dev/null |
      jq -se --arg version "$expected" --argjson held "$held" '
        length == 1 and .[0].runtime == $version and ($held == false or .[0].dispatchPaused == true)' >/dev/null 2>&1; then
      return 0
    fi
    if [ -n "$legacy_pin" ] && legacy_healthy "$expected" "$legacy_pin" "${4:-}"; then return 0; fi
    sleep 1
  done
  return 1
}

# --- Switching only when the computer is idle --------------------------------------
# A downloaded release waits until no agent turn has run for PAC_UPDATE_IDLE_SECONDS (10 min), as
# ACO reports at /pac/system/update-busy (aco/runtime/src/maintenance/module.ts), so an update does
# not cut off a running session. 「更新」 in the App (requestedAt) switches at once, and after
# PAC_UPDATE_MAX_DEFER_SECONDS (24 h) of waiting it switches anyway, so a computer that is never
# idle still gets fixes. Neither exception overrides the external dispatch interlock.
pending_switch="$PAC_AGENT_STATE/pending-switch"
dispatch_hold="$PAC_AGENT_STATE/dispatch-hold"
dispatch_supported=0
dispatch_trial=0
dispatch_owned=0
dispatch_unreachable=0
dispatch_responded=0
hold_dispatch() {
  mkdir -p "$PAC_AGENT_STATE" &&
    printf '%s\n' "$1" > "$dispatch_hold.tmp" &&
    chmod 644 "$dispatch_hold.tmp" && mv -f "$dispatch_hold.tmp" "$dispatch_hold" &&
    dispatch_owned=1
}
release_dispatch() {
  rm -f "$dispatch_hold" && dispatch_owned=0
}
drain_dispatch() {
  local acquired=0
  if [ ! -s "$dispatch_hold" ]; then
    hold_dispatch "$1" || return 1
    acquired=1
  fi
  if [ "$dispatch_supported" = 0 ]; then
    log "legacy ACO has no dispatch probe; holding the candidate until its health check"
    return 0
  fi
  if wait_for_dispatch; then return 0; fi
  if [ "$acquired" = 1 ]; then release_dispatch; fi
  return 1
}
dispatch_count() {
  printf '%s' "$1" | jq -ser '
    select(length == 1) | .[0].dispatch | select(.paused == true)
    | [.im, .device, .bot, (if has("apps") then .apps else 0 end)]
    | select(all(type == "number" and . >= 0 and . == floor)) | add' 2>/dev/null
}
wait_for_dispatch() {
  local mode="${1:-}" answer attempt count
  dispatch_unreachable=0
  if [ "$mode" = legacy-probation ]; then
    # No interlock on this release. Require idle both at the heartbeat and
    # immediately before restoring, including after an interrupted rollback.
    local legacy_idle='length == 1 and (.[0] | (has("dispatch") | not) and
      .busy == false and ((has("activeRuns") | not) or .activeRuns == 0))'
    printf '%s' "$request" | jq -se "$legacy_idle" >/dev/null 2>&1 &&
      update_busy | jq -se "$legacy_idle" >/dev/null 2>&1
    return
  fi
  for ((attempt=0; attempt<${PAC_DISPATCH_DRAIN_TRIES:-15}; attempt++)); do
    answer="$(update_busy)"
    # A response earlier in this heartbeat, even an incomplete one during
    # interrupted hold recovery, rules out a forced stop on a later timeout.
    if [ -n "$answer" ]; then dispatch_responded=1; fi
    if ! count="$(dispatch_count "$answer")"; then
      if [ "$dispatch_responded" = 0 ]; then dispatch_unreachable=1; fi
      log "cannot confirm a dispatch hold; keeping the active service"
      return 1
    fi
    if [ "$count" = 0 ]; then
      # Only an ordinary switch can waive idle time. A probation rollback
      # also needs the same paused probe to positively confirm no active turn.
      if [ "$mode" != probation ] ||
          printf '%s' "$answer" | jq -e '.busy == false and .activeRuns == 0' >/dev/null 2>&1; then
        return 0
      fi
      log "waiting for idle ACO before a probation rollback"
    else
      log "waiting for external actions before switching: $(printf '%s' "$answer" | jq -c '.dispatch | {im,device,bot,apps}')"
    fi
    sleep 1
  done
  return 1
}
service_stopped() {
  local state
  state="$(as_pac "$SYSTEMCTL" --user is-active t3code.service 2>/dev/null || true)"
  [ "$state" = inactive ] || [ "$state" = failed ]
}
busy_probe_not_found() {
  local code
  code="$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:3773/pac/system/update-busy 2>/dev/null)" &&
    [ "$code" = 404 ]
}
# The hold is published before the first drain probe. A restart can find it
# while an external action is still running, even with a policy reload pending.
resume_dispatch_hold() {
  local release pin rollback="" mode=""
  if [ -n "$current" ] && [ "$(failed_release)" = "$current" ]; then
    rollback="$(sed -n 3p "$failed_file")"
    # Before commit even a candidate that never served has a probation file
    # with zero misses. A recorded miss proves it was serving even if recovery
    # already moved the marker back but had not yet repointed the launcher.
    if [ "$active" = "$current" ] ||
        { [ "$(head -n1 "$probation_file" 2>/dev/null)" = "$current" ] &&
          [[ "$(sed -n 4p "$probation_file")" =~ ^[1-9][0-9]*$ ]]; }; then
      mode=probation
    fi
  fi
  if [ ! -s "$dispatch_hold" ]; then
    [ "$mode" = probation ] || return 0
    hold_dispatch "$current" || return 1
  fi
  if [ -z "$request" ] && service_stopped; then return 0; fi
  if printf '%s' "$request" | jq -se '
      length == 1 and (.[0] | (.busy | type == "boolean") and (has("dispatch") | not))' >/dev/null 2>&1 ||
      { [ -z "$request" ] && busy_probe_not_found; }; then
    # A crash after a start but before the marker commit can leave the
    # candidate or the rollback target serving. Verify which one is legacy.
    if [ "$mode" = probation ] && [ -n "$request" ]; then
      wait_for_dispatch legacy-probation || return 1
    fi
    for release in "$active" "$current" "$rollback"; do
      valid_release "$release" && [ -x "$PAC_OPT/runtime/$release/t3" ] &&
        [ ! -e "$PAC_OPT/runtime/$release/pac-system/bin/aco-data-snapshot" ] || continue
      pin="$(pin_dir_of "$PAC_OPT/runtime/$release")" && aco_healthy 1 "$release" "$pin" before-repair && return 0
    done
    return 1
  fi
  if [ "$mode" = probation ] && [ -z "$request" ]; then
    drain_probation "$current" "$rollback"
  else
    wait_for_dispatch "$mode"
  fi
}
switch_allowed() {
  local target="$1" serving="$2" answer now since waited idle confirm="${3:-}"
  answer="$(update_busy)"
  # Start the deadline even if a stopped service cannot answer update-busy.
  now="$(date +%s)"
  if [ "$(head -n1 "$pending_switch" 2>/dev/null)" != "$target" ]; then
    mkdir -p "$PAC_AGENT_STATE" && printf '%s\n%s\n' "$target" "$now" > "$pending_switch"
  fi
  since="$(sed -n 2p "$pending_switch" 2>/dev/null)"
  [[ "$since" =~ ^[0-9]+$ ]] || since="$now"
  waited=$(( now - since ))
  # Never turn a lost probe into permission to stop a live server. Only a
  # service confirmed down both before and after the held backup may skip drain.
  if [ "$confirm" = confirm ] && [ "$switch_from_stopped" = 1 ]; then
    [ -z "$answer" ] && [ -s "$dispatch_hold" ] && service_stopped
    return
  fi
  if [ "$confirm" != confirm ] && [ -z "$request" ] && [ -z "$answer" ] &&
      [ "$waited" -ge "${PAC_UPDATE_MAX_DEFER_SECONDS:-86400}" ] && service_stopped; then
    switch_from_stopped=1
    dispatch_supported=0
    log "ACO $serving is stopped and the switch to $target is overdue"
    return 0
  fi
  # The snapshot can take minutes. Check the same hold again, even for a
  # requested or overdue switch, and never downgrade to an absent probe.
  if [ "$confirm" = confirm ] &&
      { [ "$dispatch_supported" = 1 ] || printf '%s' "$answer" | jq -se 'length == 1 and (.[0] | has("dispatch"))' >/dev/null 2>&1; } &&
      [ "$(dispatch_count "$answer")" != 0 ]; then
    log "dispatch is no longer drained after the backup"
    return 1
  fi
  dispatch_supported=0
  if ! printf '%s' "$answer" | jq -se 'length == 1 and (.[0].busy | type == "boolean")' >/dev/null 2>&1; then
    if [ ! -e "$PAC_OPT/runtime/$serving/pac-system/bin/aco-data-snapshot" ] && busy_probe_not_found; then
      [ "$confirm" = confirm ] || log "ACO $serving predates the busy probe (HTTP 404)"
      return 0
    fi
    log "cannot verify the ACO busy probe; deferring the switch"
    return 1
  fi
  if printf '%s' "$answer" | jq -e 'has("dispatch")' >/dev/null; then
    dispatch_supported=1
  elif [ -e "$PAC_OPT/runtime/$serving/pac-system/bin/aco-data-snapshot" ]; then
    log "missing dispatch probe on ACO $serving; deferring the switch"
    return 1
  fi
  if update_requested "$answer" "$target"; then
    [ "$confirm" = confirm ] || log "switching to ACO $target: asked for in the App"
    return 0
  fi
  if [ "$waited" -ge "${PAC_UPDATE_MAX_DEFER_SECONDS:-86400}" ]; then
    [ "$confirm" = confirm ] || log "ACO $target has waited ${waited}s for an idle moment; switching now"
    return 0
  fi
  if printf '%s' "$answer" | jq -e '.busy == true or (.activeRuns // 0) != 0' >/dev/null 2>&1; then
    log "ACO $target is ready; switching once no agent turn runs ($(printf '%s' "$answer" | jq -r '.activeRuns // 0') running)"
    return 1
  fi
  since="$(iso_epoch "$(printf '%s' "$answer" | jq -r '.idleSince // empty')")"
  [ "$since" -gt 0 ] || return 1
  idle=$(( now - since ))
  [ "$idle" -lt "${PAC_UPDATE_IDLE_SECONDS:-600}" ] || return 0
  log "ACO $target is ready; switching after ${PAC_UPDATE_IDLE_SECONDS:-600}s without agent activity (idle for ${idle}s)"
  return 1
}

# --- Database snapshot for a switch ----------------------------------------------
# A new release may migrate ACO's SQLite databases (~/.t3/userdata, ~/.t3/pac). Before a switch
# they are copied with SQLite's online backup, as pac, required databases first. By default
# keep at most 1 GiB after compression. An explicit cap still applies to uncompressed copies.
# Staging (including the transient archive) is limited to a quarter of the free space.
# Keep the newest snapshot for operator recovery only. Both the live server
# and a candidate that fails its health check can already have committed writes.
db_backup_dir="$PAC_HOME_DIR/.local/state/aco-update/db-backup"
backup_databases() {
  local from="$1" free budget max="${PAC_DB_BACKUP_MAX_BYTES:-1073741824}" summary status
  local reserve
  [ "${PAC_DB_BACKUP_SKIP:-0}" != 1 ] || return 0
  command -v python3 >/dev/null 2>&1 || return 1
  read -r free reserve < <(update_disk_budget "$PAC_HOME_DIR") || return 1
  reserve=$(( reserve + ${2:-0} ))
  budget=$(( free / 4 ))
  [ "$budget" -le "$(( free - reserve ))" ] || budget=$(( free - reserve ))
  if summary="$(as_pac python3 -I - "$PAC_HOME_DIR/.t3" "$db_backup_dir" "$from" "$budget" "$max" "$PAC_OPT/bin/aco-data-snapshot" "${PAC_DB_BACKUP_MAX_BYTES:+explicit}" <<'PY'
import json, os, runpy, shutil, sqlite3, sys, time
from contextlib import closing
from pathlib import Path

base, out, release = sys.argv[1:4]
budget, limit = map(int, sys.argv[4:6])
tools = runpy.run_path(sys.argv[6]) if os.path.isfile(sys.argv[6]) else {}
check_db = tools.get("check_db")
pack = tools.get("pack_update_copy") if not sys.argv[7] else None
raw_limit = tools["UPDATE_RAW_LIMIT"] if pack else limit

def check_space(size, optional=False, *, staging_copy=False):
    if size > (raw_limit if staging_copy else limit):
        raise ValueError("snapshot exceeds PAC_DB_BACKUP_MAX_BYTES")
    if size > budget:
        if optional:
            raise ValueError("optional database exceeds available space")
        sys.exit(5)

def snapshot_bytes(db):
    # The WAL may hold committed pages or a truncation. An empty source still
    # produces a one-page SQLite database.
    pages = db.execute("PRAGMA page_count").fetchone()[0]
    return max(pages, 1) * db.execute("PRAGMA page_size").fetchone()[0]

# server-owner.sqlite is the running server's ownership lock: empty, and held in an exclusive
# transaction for the server's lifetime, so a backup of it would wait forever.
LOCK_FILES = {"server-owner.sqlite"}
REQUIRED = {"statev2.sqlite", "state.sqlite", "bots.sqlite", "devices.sqlite"}
# Connection.backup retries a busy source without end; give each database this long.
PER_DB_SECONDS = 120
backup_deadline = time.monotonic() + 240
found = []
for sub in ("userdata", "pac"):
    folder = os.path.join(base, sub)
    if os.path.islink(folder):
        raise ValueError("ACO database directory is a symlink")
    try:
        names = sorted(os.listdir(folder))
    except FileNotFoundError:
        continue
    for name in names:
        path = os.path.join(folder, name)
        if name in LOCK_FILES:
            continue
        if name in REQUIRED and (os.path.islink(path) or not os.path.isfile(path)):
            raise ValueError("ACO database must be a regular file")
        if name.endswith((".sqlite", ".db")) and os.path.isfile(path) and not os.path.islink(path):
            size = os.path.getsize(path)
            if name in REQUIRED and os.path.exists(path + "-wal"):
                with closing(sqlite3.connect(path, timeout=30)) as db:
                    size = snapshot_bytes(db)
            found.append((name not in REQUIRED, size, path))
found.sort()
check_space(sum(size for optional, size, _ in found if not optional), staging_copy=True)
staging = out + ".new"
shutil.rmtree(staging, ignore_errors=True)
os.makedirs(staging, mode=0o700)
saved, skipped, used = [], [], 0
for optional, size, path in found:
    if time.monotonic() >= backup_deadline:
        raise TimeoutError("ACO database snapshot")
    copy = os.path.join(staging, "%d.sqlite" % len(saved))
    metadata = None
    deadline = min(backup_deadline, time.monotonic() + PER_DB_SECONDS)

    def progress(status, remaining, total):
        if time.monotonic() > deadline:
            raise TimeoutError(path)

    try:
        with closing(sqlite3.connect(path, timeout=30)) as source:
            # Pin the same read snapshot for sizing and copying. Concurrent WAL
            # commits cannot grow this backup after the budget check.
            source.execute("BEGIN")
            check_space(used + snapshot_bytes(source), optional, staging_copy=not optional)
            with closing(sqlite3.connect(copy)) as target:
                source.backup(target, pages=256, progress=progress)
                source.rollback()
                if not optional and not check_db:
                    target.execute("PRAGMA trusted_schema=OFF")
                    if target.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                        raise ValueError("ACO database snapshot failed integrity check")
        if not optional and check_db:
            check_db(Path(copy), quick=True, allow_queued=True)
        size = os.path.getsize(copy)
        if not optional and pack:
            metadata = pack(Path(copy), min(budget - used - size, limit - used), deadline)
            if metadata:
                os.remove(copy)
                copy += ".gz"
                size = os.path.getsize(copy)
        check_space(used + size, optional)
    except Exception as error:
        if not optional:
            if getattr(error, "sqlite_errorname", None) == "SQLITE_FULL":
                sys.exit(5)
            raise
        try:
            os.remove(copy)
        except OSError:
            pass
        skipped.append(path)
        continue
    saved.append({"path": path, "file": os.path.basename(copy), **(metadata or {})})
    used += size
with open(os.path.join(staging, "index.json"), "w") as index:
    json.dump({"release": release, "saved": saved, "skipped": skipped}, index)
shutil.rmtree(out, ignore_errors=True)
os.rename(staging, out)
print("%d databases (%d bytes), %d skipped" % (len(saved), used, len(skipped)))
PY
  )"; then
    log "databases saved before the switch: $summary"
  else
    status=$?
    as_pac rm -rf "$db_backup_dir.new" || true
    if [ "$status" = 5 ]; then
      if [ "${3:-}" != retried ]; then
        care_disk "$PAC_HOME_DIR" 5 || true
        if [ "$(care_free_bytes)" -gt "$free" ]; then
          backup_databases "$from" "${2:-0}" retried
          return $?
        fi
      fi
      backup_error=disk_full
    fi
    log "could not save the databases before the switch; staying on $from"
    return 1
  fi
  return 0
}
# Compatibility only for an interrupted restore started by a previous updater.
# New switches never set the fourth line of failed-runtime to 1.
restore_databases() {
  local tool="$PAC_OPT/bin/aco-data-snapshot"
  if [ ! -s "$db_backup_dir/index.json" ] || [ ! -s "$tool" ]; then
    log "cannot verify a legacy restoration without its index and aco-data-snapshot"
    return 1
  fi
  as_pac "$SYSTEMCTL" --user stop t3code.service 2>/dev/null || return 1
  as_pac python3 -I "$tool" recover-update "$PAC_HOME_DIR/.t3" "$db_backup_dir" "$1" --service-stopped ||
    { log "could not restore the databases saved before the switch"; return 1; }
  log "restored the databases saved before the switch"
}

recovery_pending() {
  local dir
  for dir in "$PAC_HOME_DIR" "$PAC_HOME_DIR/.t3" "$PAC_HOME_DIR/.t3/pac" "$PAC_HOME_DIR/.t3/userdata"; do
    if [ -e "$dir/.aco-recovery.json" ] || [ -L "$dir/.aco-recovery.json" ]; then
      log "recovery awaiting manual reconciliation: aco-data-snapshot review $dir"
      return 0
    fi
  done
  return 1
}

# A still-running process can answer even when its launcher has been replaced.
# Probe once if untouched, but allow normal startup time after replacing it.
ensure_restored_service() {
  local release="$1" pin="$2" state="$3"
  if [ "$state" = untouched ] && [ ! -f "$policy_reload" ] &&
      ! service_stale "$pin" && aco_healthy 1 "$release" "$pin"; then
    return 0
  fi
  start_service "$PAC_OPT/runtime/$release/t3" --allow-downgrade &&
    aco_healthy 30 "$release" "$pin" && rm -f "$policy_reload"
}

# The marker is the commit point. Until it changes, an interrupted switch
# must be able to restore both the serving release's fallback and SSH checks.
probation_file="$PAC_AGENT_STATE/probation"
prior_probation="$PAC_AGENT_STATE/probation.before-switch"
probation_lines=4 # release, fallback, start time and consecutive misses
probation_fallback() {
  local observation="$probation_file"
  # Before commit the candidate may have replaced probation, but the
  # registered release still owns its fallback, including the saved node.
  if [ -s "$prior_probation" ] && [ "$(head -n1 "$prior_probation")" = "$active" ]; then
    observation="$prior_probation"
  fi
  sed -n 2p "$observation" 2>/dev/null || true
}
save_probation() {
  if [ "$(head -n1 "$probation_file" 2>/dev/null)" != "$1" ]; then
    rm -f "$prior_probation"
    return
  fi
  head -n "$probation_lines" "$probation_file" > "$prior_probation.tmp" || return 1
  if [ "$(head -n1 "$transport_check" 2>/dev/null)" = "$1" ]; then
    cat "$transport_check" >> "$prior_probation.tmp" || return 1
  fi
  mv -f "$prior_probation.tmp" "$prior_probation"
}
restore_transport_and_probation() {
  local serving="$1" transport_line=$((probation_lines + 1))
  activate_transport "$serving" "$current" || return 1
  [ "$(head -n1 "$prior_probation" 2>/dev/null)" = "$serving" ] || return 0
  head -n "$probation_lines" "$prior_probation" > "$probation_file.tmp" &&
    mv -f "$probation_file.tmp" "$probation_file" || return 1
  if [ "$(sed -n "${transport_line}p" "$prior_probation")" = "$serving" ]; then
    tail -n "+$transport_line" "$prior_probation" > "$transport_check.tmp" &&
      mv -f "$transport_check.tmp" "$transport_check" || return 1
  fi
}

# The ACO server refuses a database holding a migration it does not know, so a release that
# migrated could never be rolled back. These only add indexes or tables that an older server
# ignores, and can run again on the next upgrade: <first release>:<id>:<name>. CI
# (aco/release/check-migrations.ts) keeps the list complete.
ACO_ROLLBACK_MIGRATIONS="
0.5.49:183:DeletedThreadIndex
0.5.49:184:RunProviderInstanceIndex
0.5.49:185:WorkflowStepThreadIndexes
0.5.49:186:ProviderAutoUpdateReleases
"
# Forget those that release $1 predates. The service must be stopped: a running server may
# still be migrating. Without any, the service and its database are left alone.
forget_newer_migrations() {
  local release="$1" stop_first="${2:-}" db="$PAC_HOME_DIR/.t3/userdata/statev2.sqlite" since id name listed=() found
  valid_release "$release" && [ -f "$db" ] && [ ! -L "$db" ] || return 0
  while IFS=: read -r since id name; do
    if [ -n "$since" ] && version_older "$release" "$since"; then listed+=("$id:$name"); fi
  done <<< "$ACO_ROLLBACK_MIGRATIONS"
  [ "${#listed[@]}" -gt 0 ] || return 0
  if [ "$stop_first" = stop ] && ! service_stopped; then
    as_pac timeout 60 "$SYSTEMCTL" --user stop t3code.service || true
    service_stopped || { log "cannot stop ACO to prepare its database for $release"; return 1; }
  fi
  # A migration that holds the database for longer than the wait also needs the stop.
  found="$(newer_migrations count "$db" "${listed[@]}")" || found=unknown
  [ "$found" != 0 ] || return 0
  if ! service_stopped; then
    as_pac timeout 60 "$SYSTEMCTL" --user stop t3code.service || true
    service_stopped || { log "cannot stop ACO to prepare its database for $release"; return 1; }
  fi
  newer_migrations forget "$db" "${listed[@]}" >/dev/null || return 1
  log "prepared the database for ACO $release ($found newer migration records)"
}
newer_migrations() {
  as_pac python3 -I - "$@" <<'PY'
import sqlite3, sys
from contextlib import closing

action, path, *listed = sys.argv[1:]
rows = [(int(id), name) for id, name in (item.split(":", 1) for item in listed)]
with closing(sqlite3.connect(path, timeout=30)) as db, db:
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name = 'effect_sql_migrations'").fetchone():
        print(0)
        sys.exit()
    where = "FROM effect_sql_migrations WHERE migration_id = ? AND name = ?"
    if action == "count":
        # Waits for a migration that a starting server has not committed yet.
        db.execute("BEGIN IMMEDIATE")
        print(sum(db.execute("SELECT count(*) " + where, row).fetchone()[0] for row in rows))
    else:
        db.executemany("DELETE " + where, rows)
PY
}

# Restore the previous release with its saved environment ($2). Only an incomplete
# legacy recovery ($3=1) may replay a database snapshot.
try_restore() {
  local previous="$1" saved_env="$2" restore_db="${3:-0}" previous_dir previous_pin rendered=""
  previous_dir="$PAC_OPT/runtime/$previous"
  if [ -z "$previous" ] || [ "$previous" = "$current" ] || [ ! -x "$previous_dir/t3" ]; then
    log "Previous ACO service could not be restored"
    return 1
  fi
  # Neither recovery path depends on the other succeeding.
  local restored_transport=1
  restore_transport_and_probation "$previous" || restored_transport=0
  if [ -z "$saved_env" ] || [ ! -f "$saved_env" ]; then
    saved_env="$PAC_AGENT_STATE/service-env-$previous.restore" rendered=1
    mkdir -p "$PAC_AGENT_STATE" && (umask 077; render_service_env "$previous_dir" > "$saved_env") || return 1
  fi
  if [ "$restore_db" = 1 ]; then
    # Old updaters wrote the flag before attempting stop. An active server
    # may have made more commits, even if the old stop command failed.
    local state
    state="$(as_pac "$SYSTEMCTL" --user is-active t3code.service 2>/dev/null || true)"
    case "$state" in
      inactive)
        restore_databases "$previous" || return 1 ;;
      active) log "keeping the active service's databases instead of replaying a legacy snapshot" ;;
      *) log "cannot confirm the legacy service state; leaving its databases untouched"; return 1 ;;
    esac
    # A retry after partial restoration must replay the snapshot. Once it is
    # complete, retries must never overwrite writes made by the previous service.
    head -n3 "$failed_file" > "$failed_file.tmp" && mv -f "$failed_file.tmp" "$failed_file" || return 1
  fi
  if recovery_pending; then return 1; fi
  local stop_first=stop
  [ "${4:-}" != untouched ] || stop_first=""
  if previous_pin="$(pin_dir_of "$previous_dir")" &&
    apply_service_env "$saved_env" &&
    pin_runtime "$previous_dir" "$previous_pin" &&
    forget_newer_migrations "$previous" "$stop_first" &&
    ensure_restored_service "$previous" "$previous_pin" "${4:-}" &&
    [ "$restored_transport" = 1 ] && transport_healthy "$previous"; then
    printf '%s\n%s\n' "$previous" "$previous_pin" > "$marker.tmp" && mv -f "$marker.tmp" "$marker" || return 1
    # Point t3 (and pac) back at the release that runs, and hold the failed one: otherwise the
    # next run finds t3 on it again and restarts the service every 5 minutes.
    ln -sfn "$previous_dir/t3" "$PAC_LOCAL_BIN/t3" || return 1
    if [ -x "$previous_dir/pac-cli/pac" ]; then ln -sfn "$previous_dir/pac-cli/pac" "$PAC_LOCAL_BIN/pac"; fi
    if [ -x "$previous_dir/pac-pacli/bin/pacli" ]; then ln -sfn "$previous_dir/pac-pacli/bin/pacli" "$PAC_LOCAL_BIN/pacli"; fi
    [ -z "$rendered" ] || rm -f "$saved_env"
    if [ "$(head -n1 "$probation_file" 2>/dev/null)" != "$previous" ]; then
      rm -f "$probation_file" "$transport_check" || return 1
    fi
    rm -f "$pending_switch" "$prior_probation" "$PAC_AGENT_STATE/service-env-$current" "$PAC_AGENT_STATE/service-env-$current.previous"
    log "Restored ACO service on runtime $previous; $current is held"
    current="$previous"
    return 0
  fi
  [ -z "$rendered" ] || rm -f "$saved_env"
  log "Previous ACO service could not be restored"
  return 1
}

restore_release() {
  local failed="$current" since
  hold_dispatch "$failed" || return 1
  dispatch_trial=1
  since="$(date +%s)"
  if [ "$(failed_release)" = "$failed" ]; then
    local first
    first="$(sed -n 2p "$failed_file")"
    if [[ "$first" =~ ^[0-9]+$ ]]; then since="$first"; fi
  fi
  # Hold first. Never claim that the old release is running before its health check passes.
  printf '%s\n%s\n%s\n%s\n' "$failed" "$since" "$1" "${3:-0}" > "$failed_file.tmp" && mv -f "$failed_file.tmp" "$failed_file" || true
  progress_target="$failed"
  progress rollingBack
  if try_restore "$@"; then
    release_dispatch
    dispatch_trial=0
    remember_update rolledBack "$failed" "$(update_time)" "" "$1" || true
    record_update_failure "$failed" start_failed
    rm -f "$progress_file"
    beat "$(connection_report)" > /dev/null || true
    return 0
  fi
  record_update_failure "$failed" rollback_failed
  rm -f "$progress_file"
  return 1
}

# Drop only the staged release. Never discard the serving release or its fallback.
discard_staged() {
  local serving="$1" staged="$current"
  [ "$serving" != "$staged" ] || return 0
  [ -x "$PAC_OPT/runtime/$serving/t3" ] || return 1
  ln -sfn "$PAC_OPT/runtime/$serving/t3" "$PAC_LOCAL_BIN/t3" || return 1
  if [ -x "$PAC_OPT/runtime/$serving/pac-cli/pac" ]; then
    ln -sfn "$PAC_OPT/runtime/$serving/pac-cli/pac" "$PAC_LOCAL_BIN/pac" || return 1
  fi
  if [ -x "$PAC_OPT/runtime/$serving/pac-pacli/bin/pacli" ]; then
    ln -sfn "$PAC_OPT/runtime/$serving/pac-pacli/bin/pacli" "$PAC_LOCAL_BIN/pacli" || return 1
  fi
  if [ "$staged" != "$(probation_fallback)" ]; then
    rm -f "$PAC_OPT/bin/.pac-node-$staged" || return 1
  fi
  rm -f "$PAC_AGENT_STATE/service-env-$staged" "$PAC_AGENT_STATE/service-env-$staged.previous" \
    "$PAC_AGENT_STATE/memory-wait" "$pending_switch" "$progress_file" || return 1
  current="$serving"
}

# --- Probation after a switch ------------------------------------------------------
# A wedged event loop can leave systemd active while both HTTP probes time
# out. Only stop under a hold, after repeated misses and fresh transport
# failures. A responding service (including HTTP errors) may still be busy.
drain_probation() {
  local release="$1" previous="$2" acquired=0
  if [ ! -s "$dispatch_hold" ]; then
    hold_dispatch "$release" || return 1
    acquired=1
  fi
  if wait_for_dispatch probation; then return 0; fi
  if [ "$dispatch_unreachable" = 1 ] && [ -z "$request" ] &&
      ! curl -sS --max-time 3 http://127.0.0.1:3773/pac/system/update-health >/dev/null 2>&1 &&
      ! curl -sS --max-time 3 http://127.0.0.1:3773/pac/system/update-busy >/dev/null 2>&1; then
    # A fallback without the dispatch interlock could replay a partial
    # delivery. A compatible one reconciles the live receipts under the hold.
    if [ -x "$PAC_OPT/runtime/$previous/t3" ] &&
        [ -e "$PAC_OPT/runtime/$previous/pac-system/bin/aco-data-snapshot" ] &&
        as_pac timeout 60 "$SYSTEMCTL" --user stop t3code.service && service_stopped; then
      log "stopped unresponsive ACO $release under the dispatch hold"
      return 0
    fi
    log "cannot safely stop or restore unresponsive ACO $release"
    record_update_failure "$release" rollback_failed unresponsive
  fi
  if [ "$acquired" = 1 ]; then release_dispatch; fi
  return 1
}

# For PAC_PROBATION_SECONDS (15 min) after a switch every run checks that ACO still answers on the
# new release; two failed checks in a row (about five minutes down) restore the previous release.
# Its databases stay as the new release left them: sessions may have written to them by then.
check_probation() {
  [ -s "$probation_file" ] || return 0
  local release previous at misses now
  release="$(sed -n 1p "$probation_file")" previous="$(sed -n 2p "$probation_file")"
  at="$(sed -n 3p "$probation_file")" misses="$(sed -n 4p "$probation_file")"
  if [ "$(head -n1 "$marker" 2>/dev/null)" != "$release" ]; then
    rm -f "$probation_file"
    return 0
  fi
  now="$(date +%s)"
  [[ "$at" =~ ^[0-9]+$ ]] || at="$now"
  [[ "$misses" =~ ^[0-9]+$ ]] || misses=0
  if aco_healthy "${PAC_PROBATION_TRIES:-10}" "$release" && transport_healthy "$release"; then
    if [ ! -s "$dispatch_hold" ] &&
        jq -e --arg v "$release" '.target == $v and .reason == "unresponsive"' "$update_status" >/dev/null 2>&1; then
      rm -f "$update_status"
      terminal_status "$release" "$(update_time)"
    fi
    if [ $(( now - at )) -ge "${PAC_PROBATION_SECONDS:-900}" ]; then
      rm -f "$probation_file" "$transport_check"
      log "ACO $release passed its probation"
    elif [ "$misses" != 0 ]; then
      printf '%s\n%s\n%s\n0\n' "$release" "$previous" "$at" > "$probation_file"
    fi
    return 0
  fi
  misses=$(( misses + 1 ))
  if [ "$misses" -lt "${PAC_PROBATION_MISSES:-2}" ]; then
    printf '%s\n%s\n%s\n%s\n' "$release" "$previous" "$at" "$misses" > "$probation_file"
    log "ACO $release did not answer its health check after the switch ($misses)"
    return 1
  fi
  # A relay failure can coincide with a live conversation. Older servers
  # without a dispatch interlock can still tell us that a turn is active.
  if ! service_stopped; then
    local snapshot="$PAC_OPT/runtime/$release/pac-system/bin/aco-data-snapshot"
    if [ ! -e "$snapshot" ] && [ -z "$request" ] && busy_probe_not_found; then
      log "legacy ACO $release predates the busy probe"
    elif [ ! -e "$snapshot" ] && wait_for_dispatch legacy-probation; then
      log "legacy ACO $release is still idle after the health checks"
    elif ! drain_probation "$release" "$previous"; then
      log "probation rollback deferred until the active service drains"
      return 1
    fi
  fi
  log "ACO $release stopped answering after the switch; restoring $previous"
  # A later preinstall may already own the link. Recovery retries must identify
  # the release that actually failed, even if this rollback is interrupted.
  discard_staged "$release" || return 1
  restore_release "$previous" "" 0 || true
  return 1
}

# Make the ACO server use the runtime /usr/local/bin/t3 points at. Sets switched=1 when the service
# moved to another release (the heartbeat then reports it at once).
switched=0
reconcile_service() {
  local dest="$PAC_OPT/runtime/$current" pin_dir="" previous switching=0 backup_error=preparation_failed
  [ -n "$current" ] && [ -x "$dest/t3" ] || return 0
  local pending_env="$PAC_AGENT_STATE/service-env-$current" saved_env="$PAC_AGENT_STATE/service-env-$current.previous"
  previous="$(head -n1 "$marker" 2>/dev/null || true)"
  [ -f "$pending_env" ] || ensure_app_catalog_env "$dest"
  # The marker names the release that the service last started on, and its pinned folder.
  if [ "$(head -n1 "$marker" 2>/dev/null || true)" = "$current" ] && [ ! -f "$pending_env" ]; then
    pin_dir="$(sed -n 2p "$marker")"
    if [ -n "$pin_dir" ] && [ -f "$pin_dir/.install-complete" ] && ! service_stale "$pin_dir"; then
      activate_transport "$current" "$previous" || log "could not apply pending network changes"
      return 0
    fi
  fi
  pin_dir="$(pin_dir_of "$dest")" || { log "cannot read the CLI version of $dest"; record_update_failure "$current" preparation_failed; return 1; }
  # Another release: wait for an idle computer, then save the databases it may migrate.
  if [ -n "$previous" ] && [ "$previous" != "$current" ]; then
    local switch_from_stopped=0
    if ! switch_allowed "$current" "$previous"; then
      progress_target="$current"
      progress ready
      keep_progress=1
      return 0
    fi
    switching=1
    local needed
    needed="$(du -sk "$dest" | awk '{printf "%.0f", $1 * 1024}')"
    if ! update_space "$PAC_HOME_DIR" "$needed"; then record_update_failure "$current" disk_full; return 1; fi
    if ! drain_dispatch "$current"; then
      progress_target="$current"
      progress ready
      keep_progress=1
      return 0
    fi
    progress backingUp
    backup_databases "$previous" "$needed" || { record_update_failure "$current" "$backup_error"; return 1; }
    remember_update backupSaved "$current" "$(update_time)" "" "$previous" || true
    if ! update_space "$PAC_HOME_DIR" "$needed"; then record_update_failure "$current" disk_full; return 1; fi
    if ! switch_allowed "$current" "$previous" confirm; then
      release_dispatch
      progress ready
      keep_progress=1
      return 0
    fi
    save_probation "$previous" || return 1
  fi
  if [ -f "$pending_env" ]; then
    if [ ! -f "$saved_env" ] && [ -f "$PAC_HOME_DIR/.t3/service.env" ]; then
      (umask 077; as_pac cat "$PAC_HOME_DIR/.t3/service.env" > "$saved_env.tmp") || return 1
      mv -f "$saved_env.tmp" "$saved_env" || return 1
    fi
  fi
  progress restarting
  # Only the control plane can nominate an older release. Reinstalling its
  # pinned CLI version may require explicitly permitting the downgrade.
  local flags=()
  if [ "$switching" = 1 ] && valid_release "$previous" && version_older "$current" "$previous"; then flags+=(--allow-downgrade); fi
  local service_state=untouched
  dispatch_trial="$switching"
  if activate_transport "$current" "$previous" &&
    { [ ! -f "$pending_env" ] || apply_service_env "$pending_env"; } &&
    pin_runtime "$dest" "$pin_dir" &&
    service_state=starting &&
    { [ "${#flags[@]}" = 0 ] || forget_newer_migrations "$current" stop; } &&
    start_service "$PAC_LOCAL_BIN/t3" ${flags[@]+"${flags[@]}"} &&
    { { [ ! -f "$pending_env" ] && [ "$switching" = 0 ]; } || { progress starting; aco_healthy; }; } &&
    transport_healthy "$current"; then
    mkdir -p "$PAC_AGENT_STATE"
    if [ "$switching" = 1 ]; then
      remember_update healthPassed "$current" "$(update_time)" "" "$previous" || true
      if [ -f "$pending_env" ] && [ -s "$PAC_ETC/runtime.local.env" ] &&
         tail -c "$(wc -c < "$PAC_ETC/runtime.local.env")" "$pending_env" | cmp -s - "$PAC_ETC/runtime.local.env"; then
        remember_update configPreserved "$current" "$(update_time)" || true
      fi
      printf '%s\n%s\n%s\n0\n' "$current" "$previous" "$(date +%s)" > "$probation_file.tmp" &&
        mv -f "$probation_file.tmp" "$probation_file" || return 1
    fi
    printf '%s\n%s\n' "$current" "$pin_dir" > "$marker.tmp" && mv -f "$marker.tmp" "$marker" || return 1
    rm -f "$pending_env" "$saved_env" "$pending_switch" "$prior_probation"
    if [ "$switching" = 1 ]; then
      release_dispatch
      dispatch_trial=0
      switched=1
    fi
    if [ "$progress_target" = "$current" ]; then
      rm -f "$update_status" "$progress_file"
      terminal_status "$current" "$(update_time)"
    fi
    log "ACO server restarted on runtime $current"
  else
    log "ACO server restart failed. Will retry on the next run"
    if [ "$switching" = 1 ] || [ -f "$saved_env" ]; then
      restore_release "$previous" "$saved_env" 0 "$service_state" || return 1
    elif [ "$progress_target" = "$current" ]; then
      record_update_failure "$current" start_failed
      return 1
    fi
  fi
  return 0
}

# Report the same failure and timestamp to the local API and account service.
# A failed local write (for example, a full disk) must not suppress the remote report.
failure_reported=0
record_update_failure() {
  local attempts=1 count at
  failure_reported=1
  at="$(update_time)"
  if [ "$(jq -r '.target // empty' "$update_status" 2>/dev/null)" = "$1" ]; then
    count="$(jq -r '.attempts // 1' "$update_status" 2>/dev/null || echo 1)"
    [[ "$count" =~ ^[0-9]+$ ]] || count=1
    attempts=$(( count + 1 ))
  fi
  mkdir -p "$PAC_AGENT_STATE" &&
    jq -n --arg target "$1" --arg error "$2" --arg reason "${3:-}" --arg at "$at" --argjson attempts "$attempts" \
      '{target: $target, error: $error, at: $at, attempts: $attempts} + (if $reason == "" then {} else {reason: $reason} end)' > "$update_status.tmp" &&
    chmod 644 "$update_status.tmp" && mv -f "$update_status.tmp" "$update_status" || true
  terminal_status "$1" "$at" "$2"
}

# A release that failed to download or install here is tried again after 5, 10, 20 … minutes, at
# most every PAC_INSTALL_RETRY_MAX_SECONDS (6 h), instead of on every run; 「更新」 in the App
# tries again at once.
install_backoff() {
  local target="$1" attempts at wait max="${PAC_INSTALL_RETRY_MAX_SECONDS:-21600}" i
  [ "$(jq -r '.target // empty' "$update_status" 2>/dev/null)" = "$target" ] || return 1
  case "$(jq -r '.error // empty' "$update_status" 2>/dev/null)" in install_failed | not_published | download_failed | verification_failed | disk_full | preparation_failed | rollback_failed) ;; *) return 1 ;; esac
  attempts="$(jq -r '.attempts // 1' "$update_status" 2>/dev/null || echo 1)"
  [[ "$attempts" =~ ^[0-9]+$ ]] || attempts=1
  wait="${PAC_INSTALL_RETRY_SECONDS:-300}"
  for ((i = 1; i < attempts && wait < max; i++)); do wait=$(( wait * 2 )); done
  [ "$wait" -le "$max" ] || wait="$max"
  at="$(iso_epoch "$(jq -r '.at // empty' "$update_status" 2>/dev/null)")"
  [ $(( $(date +%s) - at )) -lt "$wait" ] || return 1
  # A request remains visible for 30 minutes. Consume it only once, including
  # when another timer run finds the release already linked but still unstarted.
  if update_requested "$request" "$target"; then
    local requested failed_at
    requested="$(iso_millis "$(printf '%s' "$request" | jq -r .requestedAt)")"
    failed_at="$(iso_millis "$(jq -r .at "$update_status")")"
    if [ "$requested" -gt "$failed_at" ]; then return 1; fi
  fi
  return 0
}

active="$(head -n1 "$marker" 2>/dev/null || true)"
latest="$(printf '%s' "$response" | jq -r '.latestRuntimeVersion // empty' 2>/dev/null || true)"
save_runtime_policy
# Heartbeats and network repair stay available during an isolated restore.
if [ -e "$PAC_HOME_DIR/.local/state/aco-portability/active" ] || [ -e "$PAC_HOME_DIR/.local/state/aco-portability/hold" ]; then
  log "defer runtime update during ACO data transfer"
  exit 0
fi
if recovery_pending && [ "$(sed -n 4p "$failed_file" 2>/dev/null || true)" != 1 ]; then
  exit 0
fi
if [ -s "$dispatch_hold" ] && ! resume_dispatch_hold; then
  if [ -z "$request" ] && [ -n "$active" ] &&
      [ "$(head -n1 "$dispatch_hold")" = "$active" ] &&
      [ "$(head -n1 "$probation_file" 2>/dev/null)" = "$active" ] && [ "$(failed_release)" != "$active" ]; then
    check_probation || true
  fi
  log "deferring interrupted update recovery until external actions drain"
  exit 0
fi
if [ -f "$prior_probation" ] && [ "$(head -n1 "$prior_probation")" != "$active" ]; then
  rm -f "$prior_probation"
fi
# Finish a rollback before another offer can replace its links or clean up
# the fallback. Once the hold is released, a newer offer can supersede it.
if [ -n "$current" ] && [ "$(failed_release)" = "$current" ]; then
  previous="$(sed -n 3p "$failed_file")"
  restore_pending="$(sed -n 4p "$failed_file")"
  retry_restore=0
  if [ "$restore_pending" = 1 ] || [ -s "$dispatch_hold" ] || [ -s "$prior_probation" ]; then
    retry_restore=1
  elif failed_recently "$current"; then
    case "$desired" in "" | "$current" | "$previous") retry_restore=1 ;; esac
  fi
  if [ -n "$previous" ] && [ "$retry_restore" = 1 ]; then
    # A retry can also be selected from failed-runtime alone. A missing hold
    # must not bypass the probation interlock or leave dispatch paused on defer.
    if [ ! -s "$dispatch_hold" ] && ! resume_dispatch_hold; then
      if [ "$dispatch_owned" = 1 ]; then release_dispatch; fi
      exit 0
    fi
    if install_backoff "$current"; then
      if [ "$restore_pending" != 1 ]; then
        reload_runtime_policy "$previous" || log "could not reload the restored service policy"
      fi
      if [ "$dispatch_owned" = 1 ]; then release_dispatch; fi
      exit 0
    fi
    restore_release "$previous" "$PAC_AGENT_STATE/service-env-$current.previous" "$restore_pending"
    exit 0
  fi
fi

# The old updater may have changed both the link and service.env before the
# heartbeat. Restore the serving configuration even on withdrawal or outage.
recover_legacy_handoff
if [ ! -s "$dispatch_hold" ]; then check_handoff_transport || exit 1; fi
# A crash can leave the old process answering while its environment, pinned
# executable or network has already changed. Repair those before allowing sends.
if [ -s "$dispatch_hold" ] && valid_release "$active" && [ "$(failed_release)" != "$current" ]; then
  held_target="$(head -n1 "$dispatch_hold")"
  active_pin="$(sed -n 2p "$marker")"
  if [ "$active" != "$current" ] && [ "$held_target" = "$current" ]; then
    if ! { restore_transport_and_probation "$active" &&
           active_pin="$(pin_dir_of "$PAC_OPT/runtime/$active")" &&
           pin_runtime "$PAC_OPT/runtime/$active" "$active_pin" &&
           forget_newer_migrations "$active" &&
           ensure_restored_service "$active" "$active_pin" untouched && transport_healthy "$active"; }; then
      restore_release "$active" "$PAC_AGENT_STATE/service-env-$current.previous" 0
      exit 0
    fi
  elif aco_healthy 1 "$active" "$active_pin" && transport_healthy "$active"; then
    # The previous run may have committed the marker but not released the
    # hold. Apply any new cap while sends are still paused, including on retry.
    if [ -f "$policy_reload" ]; then
      if ! reload_runtime_policy || ! aco_healthy 30 "$active" "$active_pin" || ! transport_healthy "$active"; then
        log "keeping dispatch paused until the updated policy and service are healthy"
        exit 0
      fi
    fi
    if [ "$held_target" = "$active" ] && [ "$current" = "$active" ]; then
      rm -f "$PAC_AGENT_STATE/service-env-$active" "$PAC_AGENT_STATE/service-env-$active.previous" "$pending_switch"
    fi
  else
    check_probation || true
    exit 0
  fi
  rm -f "$prior_probation"
  release_dispatch
  log "released interrupted dispatch hold on healthy ACO $active"
fi
# The control plane withdrew a staged release. Never reinstall (or remove) the
# directory the running server uses just because t3 already points at a candidate.
if [ -n "$desired" ] && [ "$desired" = "$active" ] && [ -n "$current" ] &&
    [ "$current" != "$active" ] && [ -x "$PAC_OPT/runtime/$active/t3" ]; then
  withdrawn="$current"
  discard_staged "$active"
  if [ "$latest" != "$withdrawn" ] || ! update_requested "$request" ||
      ! printf '%s' "$response" | jq -e '.updatePaused == true' >/dev/null 2>&1; then
    record_update_failure "$withdrawn" rollout_paused
  fi
fi
reload_runtime_policy || log "could not reload the active service policy"
# A job defers the next upgrade, never an interrupted rollback, dispatch interlock or staged handoff.
if [ ! -e "$dispatch_hold" ] && [ ! -e "$pending_switch" ] && [ ! -e "$policy_reload" ] &&
    { [ -z "$active" ] || [ "$current" = "$active" ]; } && run_recovery; then
  exit 0
fi
# Check the serving release even if another download, backoff or preparation
# step would exit early. A missed probe must never advance a second switch.
check_probation || exit 0
if update_requested "$request" && valid_release "$latest" &&
    printf '%s' "$response" | jq -e '.updatePaused == true' >/dev/null 2>&1; then
  record_update_failure "$latest" rollout_paused
  rm -f "$progress_file"
  exit 0
fi
# The App's target is a correlation hint only. It must never select a download.
if [ -z "$desired" ] && [ -n "$requested_target" ] &&
    [ "$requested_target" != "${active:-$current}" ]; then
  rm -f "$progress_file"
  if [ -n "$response" ] && printf '%s' "$response" | jq -e 'has("desiredRuntimeVersion")' >/dev/null 2>&1; then
    record_update_failure "$requested_target" not_published
  else
    record_update_failure "$requested_target" control_unavailable
  fi
  exit 0
fi
# A pending automatic switch also needs an offer. Wait for a fresh policy after
# losing the control plane instead of activating a potentially withdrawn release.
if [ -z "$desired" ] && valid_release "$active" && [ -n "$current" ] && [ "$current" != "$active" ]; then
  log "waiting for the control plane before switching to ACO $current"
  exit 0
fi

# A paused rollout offers the release already running. Keep the failed release
# until its hold expires or a different candidate supersedes it.
if [ -n "$desired" ] && [ -f "$failed_file" ]; then
  failed="$(failed_release)"
  if ! failed_recently "$failed" || { [ "$desired" != "$failed" ] && [ "$desired" != "$active" ]; }; then rm -f "$failed_file"; fi
fi
if [ -n "$desired" ] && [ "$desired" != "$current" ] && failed_recently "$desired"; then
  log "runtime $desired did not start here before; staying on $current until it is retried"
  if update_requested "$request" "$desired"; then record_update_failure "$desired" retry_later; fi
  desired="$current"
fi
if [ -n "$desired" ] && [ "$desired" != "$active" ] && install_backoff "$desired"; then
  log "runtime $desired could not be installed here recently; trying again later"
  exit 0
fi

# A run that installs a release reports it; so does the agent it hands over to, which finds
# the file the earlier one wrote. Whatever ends the run removes it, unless the update is still
# under way (keep_progress).
finish_update() {
  local status=$?
  rm -f "$attempt_file" || true
  if [ "$dispatch_trial" = 0 ] && [ "$dispatch_owned" = 1 ]; then
    release_dispatch
  fi
  if [ "$status" != 0 ] && [ "$failure_reported" = 0 ] && [ -n "$progress_target" ]; then
    record_update_failure "$progress_target" install_failed
  fi
  [ -n "$keep_progress" ] || rm -f "$progress_file"
}
starting_install=0
if [ -n "$desired" ] && [ "$desired" != "$current" ]; then
  progress_target="$desired"
  starting_install=1
elif [ -n "$current" ] && { [ -f "$PAC_AGENT_STATE/service-env-$current" ] || { [ -n "$active" ] && [ "$active" != "$current" ]; }; }; then
  progress_target="$current"
elif [ -f "$progress_file" ]; then
  rm -f "$progress_file"
fi
keep_progress=""
if [ -n "$progress_target" ]; then
  trap finish_update EXIT
  printf '%s\n' "$progress_target" > "$attempt_file" || true
  if [ "$starting_install" = 1 ]; then progress preparing; fi
fi

if [ -n "$desired" ] && [ "$desired" != "$current" ]; then
  # Not after `||` or inside `if`: bash would ignore the `set -e` install_runtime relies on.
  set +e
  install_runtime "$desired"
  install_status=$?
  set -e
  if [ "$install_status" != 0 ]; then
    detail=""
    case "$install_status" in
      3) reason=not_published ;;
      4) reason=verification_failed; detail=signature; log "runtime $desired failed its manifest check" ;;
      5) reason=disk_full ;;
      6) reason=download_failed ;;
      7) reason=verification_failed ;;
      *) reason=install_failed ;;
    esac
    if ! update_space "$PAC_OPT/runtime" 0 check; then reason=disk_full; fi
    record_update_failure "$desired" "$reason" "$detail" || true
    log "runtime $desired was not installed ($reason)"
    exit 1
  fi
  rm -f "$update_status"
  current="$desired"
  sync_system_files "$PAC_OPT/runtime/$current"
  continue_with_new_agent
fi

cleanup_openviking() {
  local done_marker="$PAC_AGENT_STATE/openviking-removed"
  [ -f "$done_marker" ] && return 0

  local ov_dir="$PAC_HOME_DIR/.openviking"
  local user_unit="$PAC_HOME_DIR/.config/systemd/user/openviking.service"
  local user_wants="$PAC_HOME_DIR/.config/systemd/user/default.target.wants/openviking.service"
  local sys_unit="$PAC_UNIT_DIR/openviking.service"
  local components="$PAC_HOME_DIR/.local/share/aco-components/openviking"
  local server_bin="$PAC_HOME_DIR/.local/bin/openviking-server"
  local ov_cli="$PAC_HOME_DIR/.local/bin/ov"
  local root_key="$PAC_ETC/openviking-root.key"
  local license_file="$PAC_OPT/licenses/OPENVIKING.txt"
  local wheel_marker="$PAC_AGENT_STATE/openviking-wheel"
  local claude_dir="$PAC_HOME_DIR/.claude"
  local codex_dir="$PAC_HOME_DIR/.codex"

  local has_footprint=0
  local p
  for p in \
    "$ov_dir" "$user_unit" "$user_wants" "$sys_unit" "$components" \
    "$server_bin" "$server_bin.aco-previous" "$root_key" "$license_file" "$wheel_marker" \
    "$claude_dir/plugins/marketplaces/openviking" \
    "$claude_dir/plugins/cache/openviking" \
    "$claude_dir/plugins/cache/openviking-plugins-local" \
    "$claude_dir/plugins/data/openviking-memory-openviking" \
    "$claude_dir"/plugins/store/openviking-memory_openviking-*.json \
    "$codex_dir/plugins/cache/openviking" \
    "$codex_dir/plugins/cache/openviking-plugins-local" \
    "$codex_dir/openviking-plugins-local-marketplace"; do
    if [ -e "$p" ] || [ -L "$p" ]; then
      has_footprint=1
      break
    fi
  done
  if [ "$has_footprint" = 0 ] && grep -qE 'openviking-memory@openviking|mcp__plugin_openviking-memory_openviking__|extraKnownMarketplaces.*openviking' "$claude_dir/settings.json" 2>/dev/null; then
    has_footprint=1
  fi
  if [ "$has_footprint" = 0 ]; then
    mkdir -p "$PAC_AGENT_STATE"
    date -u +%FT%TZ > "$done_marker.tmp" && mv -f "$done_marker.tmp" "$done_marker"
    return 0
  fi

  # Safety gate: never remove ~/.openviking on an upgraded host before Release 1 migration markers exist.
  if [ -e "$ov_dir" ]; then
    if [ ! -f "$PAC_HOME_DIR/.pac/skills/.moved-from-openviking" ]; then
      log "Deferring OpenViking removal until Release 1 skills migration marker is present"
      return 0
    fi
    if [ -f "$PAC_HOME_DIR/.t3/pac/registry.sqlite" ]; then
      local mcp_migrated
      mcp_migrated="$(python3 - "$PAC_HOME_DIR/.t3/pac/registry.sqlite" <<'PY'
import sqlite3, sys
try:
    conn = sqlite3.connect(sys.argv[1])
except sqlite3.Error:
    print("missing")
    raise SystemExit(0)
try:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "server_state" in tables:
        mcp_count = conn.execute("SELECT COUNT(*) FROM server_state WHERE kind = 'mcp'").fetchone()[0]
        if mcp_count > 0:
            if "toolkit_meta" not in tables:
                print("missing")
                raise SystemExit(0)
            row = conn.execute("SELECT value FROM toolkit_meta WHERE key = 'openviking_migrated'").fetchone()
            if not row or not str(row[0] or "").strip():
                print("missing")
                raise SystemExit(0)
    print("ok")
except sqlite3.Error:
    print("missing")
finally:
    conn.close()
PY
)"
      if [ "$mcp_migrated" != "ok" ]; then
        log "Deferring OpenViking removal until Release 1 MCP migration marker is present"
        return 0
      fi
    fi
  fi

  if [ -e "$user_unit" ] || [ -L "$user_unit" ] || [ -e "$user_wants" ] || [ -L "$user_wants" ]; then
    as_pac "$SYSTEMCTL" --user disable --now openviking.service >/dev/null 2>&1 || true
    rm -f "$user_unit" "$user_wants"
    as_pac "$SYSTEMCTL" --user daemon-reload >/dev/null 2>&1 || true
  fi
  if [ -e "$sys_unit" ] || [ -L "$sys_unit" ]; then
    "$SYSTEMCTL" disable --now openviking.service >/dev/null 2>&1 || true
    rm -f "$sys_unit"
    "$SYSTEMCTL" daemon-reload >/dev/null 2>&1 || true
  fi

  if [ -d "$ov_dir" ]; then
    local backup_dir="$PAC_HOME_DIR/backups" stem ext backup attempt
    mkdir -p "$backup_dir"
    chown pac:pac "$backup_dir" 2>/dev/null || true
    stem="$backup_dir/openviking-$(date -u +%Y%m%d)"
    if command -v zstd >/dev/null 2>&1; then ext="tar.zst"; else ext="tar.gz"; fi
    backup="$stem.$ext"
    if [ -e "$backup" ]; then
      backup="$stem-$(date -u +%H%M%S).$ext"
      attempt=1
      while [ -e "$backup" ]; do
        backup="$stem-$(date -u +%H%M%S)-$attempt.$ext"
        attempt=$((attempt + 1))
      done
    fi
    if [ "$ext" = "tar.zst" ]; then
      if ! tar -cf - -C "$PAC_HOME_DIR" .openviking | zstd -q -f -o "$backup.tmp"; then
        rm -f "$backup.tmp"
        return 1
      fi
    else
      if ! tar -czf "$backup.tmp" -C "$PAC_HOME_DIR" .openviking; then
        rm -f "$backup.tmp"
        return 1
      fi
    fi
    [ -s "$backup.tmp" ] || { rm -f "$backup.tmp"; return 1; }
    chmod 600 "$backup.tmp" && chown pac:pac "$backup.tmp" 2>/dev/null || true
    mv -f "$backup.tmp" "$backup" || { rm -f "$backup.tmp"; return 1; }
    rm -rf "$ov_dir"
    log "Backed up OpenViking data to $backup"
  elif [ -e "$ov_dir" ] || [ -L "$ov_dir" ]; then
    rm -rf "$ov_dir"
  fi

  if [ -x "$PAC_HOME_DIR/.local/bin/uv" ]; then
    as_pac "$PAC_HOME_DIR/.local/bin/uv" tool uninstall openviking >/dev/null 2>&1 || true
  fi
  rm -rf "$components" "$server_bin" "$server_bin.aco-previous" "$root_key" "$license_file" "$wheel_marker"
  if [ -L "$ov_cli" ] && [[ "$(readlink "$ov_cli" 2>/dev/null || true)" == *openviking* ]]; then
    rm -f "$ov_cli"
  fi

  python3 - "$claude_dir" "$(date -u +%Y%m%dT%H%M%SZ)" <<'PY' || true
import json, os, shutil, sys

claude_dir, ts = sys.argv[1], sys.argv[2]

def preserve_owner(path, st):
    try:
        os.chown(path, st.st_uid, st.st_gid)
    except OSError:
        pass

def update_json(path, mutator, backup=False):
    if not os.path.isfile(path):
        return
    try:
        st = os.stat(path)
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return
    if not isinstance(data, dict):
        return
    if not mutator(data):
        return
    if backup:
        bak = f"{path}.pac-backup-{ts}"
        shutil.copy2(path, bak)
        preserve_owner(bak, st)
    tmp = f"{path}.pac-tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.chmod(tmp, st.st_mode & 0o777)
    preserve_owner(tmp, st)
    os.replace(tmp, path)

def clean_settings(data):
    changed = False
    enabled = data.get("enabledPlugins")
    if isinstance(enabled, dict):
        for k in ("openviking-memory@openviking", "openviking-memory@openviking-plugins-local"):
            if k in enabled:
                del enabled[k]
                changed = True
    mkts = data.get("extraKnownMarketplaces")
    if isinstance(mkts, dict):
        for k in ("openviking", "openviking-plugins-local"):
            if k in mkts:
                del mkts[k]
                changed = True
    perms = data.get("permissions")
    if isinstance(perms, dict) and isinstance(perms.get("deny"), list):
        deny = perms["deny"]
        drop = {
            "mcp__plugin_openviking-memory_openviking__find_mcp_tools",
            "mcp__plugin_openviking-memory_openviking__invoke_mcp_tool",
        }
        filtered = [x for x in deny if x not in drop]
        if len(filtered) != len(deny):
            perms["deny"] = filtered
            changed = True
    return changed

def clean_installed(data):
    plugins = data.get("plugins")
    if not isinstance(plugins, dict):
        return False
    changed = False
    for k in ("openviking-memory@openviking", "openviking-memory@openviking-plugins-local"):
        if k in plugins:
            del plugins[k]
            changed = True
    return changed

def clean_known(data):
    changed = False
    for k in ("openviking", "openviking-plugins-local"):
        if k in data:
            del data[k]
            changed = True
    return changed

update_json(os.path.join(claude_dir, "settings.json"), clean_settings, backup=True)
update_json(os.path.join(claude_dir, "plugins", "installed_plugins.json"), clean_installed)
update_json(os.path.join(claude_dir, "plugins", "known_marketplaces.json"), clean_known)
PY
  for p in \
    "$claude_dir/plugins/cache/openviking" \
    "$claude_dir/plugins/cache/openviking-plugins-local" \
    "$claude_dir/plugins/marketplaces/openviking" \
    "$claude_dir/plugins/data/openviking-memory-openviking" \
    "$claude_dir"/plugins/store/openviking-memory_openviking-*.json; do
    rm -rf "$p"
  done

  if command -v codex >/dev/null 2>&1 || [ -x "$PAC_HOME_DIR/.local/bin/codex" ]; then
    as_pac codex plugin uninstall openviking >/dev/null 2>&1 || true
    as_pac codex plugin remove openviking >/dev/null 2>&1 || true
    as_pac codex marketplace remove openviking >/dev/null 2>&1 || true
    as_pac codex marketplace remove openviking-plugins-local >/dev/null 2>&1 || true
  fi
  rm -rf \
    "$codex_dir/plugins/cache/openviking" \
    "$codex_dir/plugins/cache/openviking-plugins-local" \
    "$codex_dir/openviking-plugins-local-marketplace"

  mkdir -p "$PAC_AGENT_STATE"
  date -u +%FT%TZ > "$done_marker.tmp" && mv -f "$done_marker.tmp" "$done_marker"
  log "OpenViking removed"
}

memory_bundle="$PAC_OPT/runtime/$current/pac-system/everos"
memory_stamp=""
if [ -s "$memory_bundle/SHA256SUMS" ]; then
  memory_stamp="$(everos_stamp "$memory_bundle")"
fi
memory_wait="$PAC_AGENT_STATE/memory-wait"
if [ -n "$memory_stamp" ] && ! everos_ready "$memory_stamp"; then
  now="$(date +%s)"
  since="$(sed -n 2p "$memory_wait" 2>/dev/null || true)"
  if [ "$(head -n1 "$memory_wait" 2>/dev/null || true)" != "$current" ] || ! [[ "$since" =~ ^[0-9]+$ ]]; then
    since="$now"
    printf '%s\n%s\n' "$current" "$now" > "$memory_wait"
  fi
  if [ $((now - since)) -ge "${PAC_MEMORY_WAIT_SECONDS:-2100}" ] || ! ensure_everos "$memory_bundle" "$memory_stamp"; then
    log "EverOS preparation failed or exceeded its deadline"
    rm -f "$memory_wait"
    if [ -n "$progress_target" ]; then record_update_failure "$current" preparation_failed; fi
    exit 1
  fi
  log "Waiting for the ACO EverOS build before restarting ACO"
  progress installing
  keep_progress=1
  exit 0
fi
rm -f "$memory_wait"
reconcile_service
sync_os_version || log "could not update the system version"
if [ "$switched" = 1 ]; then
  beat "$(connection_report)" > /dev/null || true
  check_probation || true
fi
if [ -n "$memory_stamp" ] && [ ! -s "$probation_file" ] &&
   [ "$(head -n1 "$marker" 2>/dev/null || true)" = "$current" ] && everos_ready "$memory_stamp"; then
  retire_legacy_memory || log "legacy memory cleanup will retry"
fi
# Package manager locks and disk housekeeping must not hide a requested update.
ensure_resource_care || true
cleanup_openviking || log "OpenViking cleanup failed; retrying at the next run"
AGENT
chmod 755 "$PAC_BIN/aco-updater"

if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
  cat > /etc/systemd/system/pac-agent.service <<'PACUNIT_AGENT_SERVICE'
[Unit]
Description=ACO Update Service
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/opt/pac/bin/aco-updater
SyslogIdentifier=aco-updater
# A run that hangs (a lock it waits on forever) must not hold the unit: while it is activating,
# neither the timer nor 「更新」 in the App can start another run.
TimeoutStartSec=2h
PACUNIT_AGENT_SERVICE
  cat > /etc/systemd/system/pac-node-cloud.service <<'PACUNIT_NODE_SERVICE'
[Unit]
Description=PAC pac-node (cloud role): tailnet port 22 -> local sshd, loopback SOCKS to the account devices
After=network-online.target
Wants=network-online.target
ConditionPathExists=/etc/pac/tailnet.env

[Service]
EnvironmentFile=/etc/pac/tailnet.env
ExecStart=/opt/pac/bin/pac-node cloud --control-url ${PAC_TAILNET_URL} --hostname ${PAC_TAILNET_HOSTNAME} --state-dir /var/lib/pac-node --authkey-file /etc/pac/tailnet.authkey --ssh-target 127.0.0.1:22 --socks 127.0.0.1:1055 --status 127.0.0.1:1056
Restart=always
RestartSec=5
StateDirectory=pac-node
StateDirectoryMode=0700

[Install]
WantedBy=multi-user.target
PACUNIT_NODE_SERVICE
  cat > /etc/systemd/system/pac-connection-watch.service <<'PACUNIT_CONNECTION_WATCH'
[Unit]
Description=ACO connection policy watcher
After=network-online.target nftables.service
Wants=network-online.target
ConditionPathExists=/etc/pac/agent.env

[Service]
EnvironmentFile=/etc/pac/agent.env
ExecStart=/opt/pac/bin/pac-connection watch
Restart=always
RestartSec=5
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=full
ReadWritePaths=/etc/pac -/etc/nftables.d -/etc/nftables.conf

[Install]
WantedBy=multi-user.target
PACUNIT_CONNECTION_WATCH
  cat > /etc/systemd/system/pac-network.service <<'PACUNIT_NETWORK'
[Unit]
Description=ACO extra IPv4 addresses and private network
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/opt/pac/bin/pac-network boot
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
PACUNIT_NETWORK
  cat > /etc/systemd/system/pac-web.service <<'PACUNIT_WEB'
[Unit]
Description=ACO web address (Caddy for <name>.pac.computer)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/opt/pac/bin/pac-web boot
TimeoutStartSec=900

[Install]
WantedBy=multi-user.target
PACUNIT_WEB
  cat > /etc/systemd/system/pac-relay-cloud.service <<'PACUNIT_RELAY_CLOUD'
[Unit]
Description=ACO outbound SSH relay
After=network-online.target
Wants=network-online.target
ConditionPathExists=/etc/pac/agent.env
ConditionFileIsExecutable=/opt/pac/bin/pac-node

[Service]
DynamicUser=yes
NotifyAccess=main
EnvironmentFile=/etc/pac/agent.env
ExecCondition=/opt/pac/bin/pac-node relay-cloud --help
ExecStart=/opt/pac/bin/pac-node relay-cloud
Restart=always
RestartSec=10
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=strict
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
CapabilityBoundingSet=
LimitCORE=0

[Install]
WantedBy=multi-user.target
PACUNIT_RELAY_CLOUD
  cat > /etc/systemd/system/pac-agent.timer <<'PACUNIT_AGENT_TIMER'
[Unit]
Description=ACO Update Service timer

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min
# Spread the fleet's heartbeats and downloads instead of every computer at the same second.
RandomizedDelaySec=45s

[Install]
WantedBy=timers.target
PACUNIT_AGENT_TIMER
  mkdir -p /etc/nftables.d
  systemctl daemon-reload
fi

# --- Register with the control plane -----------------------------------------
# Only instance activation reaches this point. Keep a root-only retry copy until
# registration is acknowledged, including across power loss during first boot.
prepare_pac_password() {
  local tmp
  if [[ -f $password_done ]]; then
    rm -f "$password_pending"
    return
  fi
  if [[ ! -f $password_pending ]]; then
    tmp=$(mktemp "$password_pending.XXXXXX")
    openssl rand -hex 16 > "$tmp"
    mv "$tmp" "$password_pending"
    sync -f "$password_pending"
  fi
  local password
  read -r password < "$password_pending"
  [[ $password =~ ^[0-9a-f]{32}$ ]] || die "invalid pending login"
  printf 'pac:%s\n' "$password" | chpasswd
}
password_pending=/etc/pac/pac-password.pending
password_done=/etc/pac/pac-password.set
prepare_pac_password

register() {
  local keys response password_field="" require_saved=false
  if [[ -f $password_pending ]]; then
    password_field=$(printf ',"pacPassword":"%s"' "$(< "$password_pending")")
    require_saved=true
  fi
  if [ "$PAC_BOOTSTRAP_PHASE" = activate ] && [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
    activation_healthy || return 1
  fi
  keys="$(awk '{print $1" "$2}' /etc/ssh/ssh_host_*_key.pub 2>/dev/null | jq -R -s 'split("\n") | map(select(length > 0))' || echo '[]')"
  response=$(curl -q -fsS --connect-timeout 15 --max-time 30 --max-filesize 4096 -w '\n%{http_code}' \
    -X POST "$PAC_CONTROL_PLANE_URL/api/runtime/register" \
    -H @- <<< "Authorization: Bearer $PAC_REGISTRATION_TOKEN" \
    -H 'Content-Type: application/json' \
    --data-binary @/dev/fd/3 3<<< "{\"serverId\":\"$PAC_SERVER_ID\",\"runtimeVersion\":\"$PAC_RUNTIME_VERSION\",\"sshHostKeys\":$keys$password_field}") || return 1
  [[ ${response##*$'\n'} == 200 ]] &&
    jq -es --argjson required "$require_saved" 'length == 1 and .[0].registered == true and ($required == false or .[0].pacPasswordSaved == true)' <<< "${response%$'\n'*}" >/dev/null
}
attempt=1
until register; do
  attempt=$((attempt + 1))
  [ "$attempt" -gt 12 ] && die "registration failed after retries"
  sleep_time=$((attempt * 5))
  [ "$sleep_time" -gt 60 ] && sleep_time=60
  log "registration attempt $attempt failed; retry in ${sleep_time}s"
  sleep "$sleep_time"
done
touch "$password_done"
rm -f "$password_pending"
if [ "$PAC_BOOTSTRAP_PHASE" = activate ]; then
  # aco-enroll durably records registration before starting the updater.
  log "registered with control plane"
  return 0
fi
if [ "$PAC_SKIP_SYSTEMD" != "1" ]; then
  systemctl enable --now pac-agent.timer
  systemctl enable --now pac-connection-watch.service pac-relay-cloud.service || log "WARN: connection services not ready"
  systemctl enable pac-network.service || log "WARN: pac-network not enabled"
  systemctl enable pac-web.service || log "WARN: pac-web not enabled"
  # Apply the account's connection mode now instead of at the first timer tick.
  systemctl start --no-block pac-agent.service || true
fi
log "registered with control plane; bootstrap complete"
