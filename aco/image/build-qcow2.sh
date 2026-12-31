#!/bin/bash
# Build into a new private staging directory; never modify the upstream disk.
set -euo pipefail
die() { echo "$*" >&2; exit 1; }
[[ $# == 5 ]] || die "usage: bash build-qcow2.sh DEBIAN_13_GENERICCLOUD_QCOW2 BASE_SHA512 ACO_VERSION MANIFEST_SHA256 NEW_OUTPUT_DIR"
base=$(realpath "$1"); base_sha512=$2; version=$3; manifest_sha=$4
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $base_sha512 =~ ^[0-9a-f]{128}$ && $manifest_sha =~ ^[0-9a-f]{64}$ ]] || die "invalid version/digest"
[[ $(uname -sm) == 'Linux x86_64' ]] || die "use an x86_64 Linux image builder with libguestfs"
for tool in qemu-img qemu-system-x86_64 cloud-localds guestfish virt-customize virt-sparsify sha256sum sha512sum jq curl zstd unzip; do
  command -v "$tool" >/dev/null || die "missing $tool"
done
here=$(cd "$(dirname "$0")" && pwd)
if [[ -n ${PAC_QCOW2_CACHE_DIR:-} ]]; then
  mkdir -p -m 0700 -- "$PAC_QCOW2_CACHE_DIR"
  PAC_QCOW2_CACHE_DIR=$(realpath -e "$PAC_QCOW2_CACHE_DIR")
  [[ $(stat -c '%u:%a' "$PAC_QCOW2_CACHE_DIR") == "$EUID:700" ]] ||
    die "PAC_QCOW2_CACHE_DIR must be private (mode 0700) and owned by the builder"
  export PAC_QCOW2_CACHE_DIR
fi
runtime_dir=""
if [[ -n ${PAC_QCOW2_RUNTIME_DIR:-} ]]; then
  runtime_dir=$(realpath -e "$PAC_QCOW2_RUNTIME_DIR")
  [[ -d $runtime_dir ]] || die "expected a directory of signed ACO release assets"
fi
parent=$(cd "$(dirname "$5")" && pwd)
out="$parent/$(basename "$5")"
[[ ! -e $out && ! -L $out ]] || die "output already exists"

include_chrome="${PAC_QCOW2_INCLUDE_CHROME:-1}"
include_desktop="${PAC_QCOW2_INCLUDE_DESKTOP_APPS:-$include_chrome}"
include_everos="${PAC_QCOW2_INCLUDE_EVEROS:-1}"
include_apps="${PAC_QCOW2_INCLUDE_APPS:-1}"
compact="${PAC_QCOW2_COMPACT:-0}"
include_harness_clis="${PAC_QCOW2_INCLUDE_HARNESS_CLIS:-1}"
# containerd keeps both compressed layers and unpacked snapshots during first boot.
default_disk_size=32G
if [[ $include_apps == 1 ]]; then default_disk_size=48G; fi
disk_size="${PAC_QCOW2_DISK_SIZE:-$default_disk_size}"
for flag in "$include_chrome" "$include_desktop" "$include_everos" "$include_apps" "$include_harness_clis"; do
  [[ $flag == 0 || $flag == 1 ]] || die "PAC_QCOW2_INCLUDE_* flags must be 0 or 1"
done
fast="${PAC_QCOW2_FAST:-0}"
[[ $fast == 0 || $fast == 1 ]] || die "PAC_QCOW2_FAST must be 0 or 1"
encoding="${PAC_QCOW2_ENCODING:-auto}"
if [[ $encoding == auto ]]; then
  encoding=zlib
  if [[ $fast == 1 ]]; then encoding=sparse; fi
  if [[ $compact == 1 ]]; then encoding=zstd; fi
fi
[[ $compact != 1 || $encoding == zstd ]] || die "Compact preloads require Zstandard disk compression"
case "$encoding" in
  sparse) compression=() ;;
  zlib) compression=(-c) ;;
  zstd) compression=(-c -o 'compression_type=zstd,cluster_size=2M') ;;
  *) die "PAC_QCOW2_ENCODING must be auto, sparse, zlib or zstd" ;;
esac
if [[ $fast == 1 ]]; then
  printf 'quit\n' | qemu-system-x86_64 -accel kvm -cpu host -nodefaults -display none -S -monitor stdio >/dev/null ||
    die "PAC_QCOW2_FAST requires a working KVM accelerator"
fi
# A privileged, isolated builder can install natively even when using KVM for boot tests.
chroot="${PAC_QCOW2_CHROOT:-0}"
[[ $chroot == 0 || ($chroot == 1 && $EUID == 0) ]] || die "PAC_QCOW2_CHROOT must be 0, or 1 as root"
[[ $compact == 0 || $compact == 1 ]] || die "PAC_QCOW2_COMPACT must be 0 or 1"
if [[ $compact == 1 && $include_apps == 1 ]]; then
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' || die "need Python 3.11+ for compact preloads"
fi
[[ $include_desktop != 1 || $include_chrome == 1 ]] || die "Agent desktop software needs Google Chrome and its sandbox"

stage=$(mktemp -d "$parent/.aco-build.XXXXXXXX")
trap 'wait; rm -rf -- "$stage"' EXIT
phase() { printf 'QCOW2 +%ss %s\n' "$SECONDS" "$*"; }
phase "verify release and base"
cd "$stage"
echo "$base_sha512  $base" | sha512sum --check --status || die "base image checksum mismatch"
qemu-img info --output=json -f qcow2 "$base" | jq -e 'has("backing-filename") | not' >/dev/null
mkdir release
origin="https://www.pac.computer/runtime/$version"
release_asset() {
  if [[ -n $runtime_dir ]]; then
    cp --reflink=auto -- "$runtime_dir/$1" "$2"
  else
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 "$origin/$1" -o "$2"
  fi
}
release_asset manifest.json release/runtime-manifest.json
echo "$manifest_sha  release/runtime-manifest.json" | sha256sum --check --status || die "runtime manifest checksum mismatch"
release_asset manifest.sig release/runtime-manifest.sig
bash "$here/../release/build-runtime-release.sh" verify "$version" "$stage/release/runtime-manifest.json" "$stage/release/runtime-manifest.sig" || die "runtime manifest signature check failed"
for f in runtime-linux-x64.tar.zst pac-node-linux-amd64 aco-component-sources.tar.gz; do
  sha=$(jq -er --arg f "$f" '.assets[$f].sha256 | select(test("^[0-9a-f]{64}$"))' release/runtime-manifest.json)
  if [[ -n $runtime_dir ]]; then
    release_asset "$f" "$f"
    echo "$sha  $f" | sha256sum --check --status || die "$f checksum mismatch"
  else
    size=$(jq -er --arg f "$f" '.assets[$f].size' release/runtime-manifest.json)
    printf '%s\0' "$sha" "$size" "$origin/$f" "$f"
  fi
done | xargs -0 -r -P 3 -n 4 bash "$here/qcow2-fetch.sh"

# Compare the actual signed archive before downloading apps or starting a guest.
mkdir runtime-check
tar --zstd --no-same-owner -xf runtime-linux-x64.tar.zst -C runtime-check --strip-components=1 \
  --wildcards '*/pac-system/bin/aco-*' '*/pac-system/bin/pac-*' '*/pac-system/systemd/*' '*/pac-system/portability/*' '*/pac-system/desktop-apps/*' '*/pac-system/packages.txt'
bash "$here/system-files.sh" --check runtime-check ||
  die "ACO $version differs from this installer. Build and sign a new ACO release from the same checkout."
rm -rf -- runtime-check
phase "verified signed runtime"

# Start independent downloads now and wait for each before copying it into the guest.
if [[ $include_chrome == 1 ]]; then
  bash "$here/preview-browser.sh" preview-browser &
  browser_pid=$!
fi
if [[ $include_desktop == 1 ]]; then
  node "$here/../../clients/web/scripts/export-agent-wallpapers.mjs" "$stage/wallpapers" &
  wallpapers_pid=$!
fi

app_catalog_sha=""
if [[ $include_apps == 1 ]]; then
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 \
    "https://www.pac.computer/app-center/catalog.json" -o app-catalog.json
  app_catalog_sha=$(sha256sum app-catalog.json | cut -d' ' -f1)
  # Optional Compose apps come from the live feed on first install. Exercise
  # that exact snapshot on the builder, without adding user data to the disk.
  node "$here/test/qcow2-catalog.mjs" app-catalog.json
  # Previously installed Open Design still uses the shipped CLI bridge.
  # Exercise the reviewed local Compose configuration separately from the feed.
  node "$here/../tools/catalog-docker.mjs" &
  compose_pid=$!
  for slug in board calendar docs paper sheets slides; do
    jq -e --arg slug "$slug" '
      (.files[$slug + "/pac-app.json"] | fromjson) as $app |
      (.files[$slug + "/pac-image.json"] | fromjson) as $archive |
      $app.id == ("pac." + $slug) and ($archive.image | type == "string") and
      $archive.image == $app.runtime.image and ($archive.image | endswith(":" + $app.version))
    ' app-catalog.json >/dev/null || die "missing or inconsistent PAC app release: $slug"
  done
  mkdir -p preloaded-images
  # Keep the catalog namespace for bundled third-party apps. Boot checks use
  # the original short names for first-party apps such as slides and docs.
  jq -er '
    .files | to_entries[]
    | select(.key | endswith("/pac-image.json"))
    | (.key | split("/") | .[:-1] | join(".")) as $slug
    | select($slug != "git")
    | (.value | fromjson)
    | [$slug, .image, .sha256, (.size | tostring)]
    | @tsv
  ' app-catalog.json | LC_ALL=C sort >preload-list.tsv
  # Ship only the apps ACO registers on first start. Everything else stays in App Center.
  sed 's/^pac[.]//' "$here/default-apps.txt" | LC_ALL=C sort >default-slugs.txt
  awk -F '\t' 'NR == FNR {keep[$1]; next} $1 in keep' default-slugs.txt preload-list.tsv >preload-kept.tsv
  mv preload-kept.tsv preload-list.tsv
  cut -f1 preload-list.tsv | cmp - default-slugs.txt || die "a default app has no image in catalog.json"
fi

printf '%s\n' "$version" >image-version
jq -r '.assets["runtime-linux-x64.tar.zst"].sha256' release/runtime-manifest.json >image-runtime.sha256
{
  for rf in /run/systemd/resolve/resolv.conf /etc/resolv.conf; do
    if [[ -r $rf ]]; then
      grep -E '^nameserver[[:space:]]+' "$rf" | grep -vE '127\.|::1' || true
    fi
  done
  printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n'
} | awk '!seen[$0]++' > build-resolv.conf
# Resize in place via qemu-img + guestfish instead of virt-resize so Debian's
# GPT partition numbers (14/15/1) and BIOS GRUB boot sectors stay intact.
# The loop mounts need a raw file. Keep that sparse working copy until the
# final conversion instead of writing an intermediate full-size QCOW2.
work_format=qcow2
if [[ $chroot == 1 && $fast == 1 ]]; then work_format=raw; fi
disk=build.$work_format
qemu-img convert -f qcow2 -O "$work_format" "$base" "$disk"
qemu-img resize -f "$work_format" "$disk" "$disk_size"
# GPT partitioning uses 512-byte sectors on this disk.
total_sectors=$(qemu-img info --output=json -f "$work_format" "$disk" | jq -er '.["virtual-size"] / 512 | select(. == floor and . > 2048)')
end_sector=$((total_sectors - 2048))
guestfish --rw --format="$work_format" -a "$disk" run : \
  part-expand-gpt /dev/sda : \
  part-resize /dev/sda 1 "$end_sector" : \
  e2fsck /dev/sda1 forceall:true : \
  resize2fs /dev/sda1 : \
  mount-ro /dev/sda1 / : ls /etc >guest-etc.txt
# Some cloud images create resolv.conf at first boot. Preserve an existing file
# or symlink (including a dangling one) and never ship the builder's DNS.
save_dns=()
restore_dns=()
if grep -Fxq resolv.conf guest-etc.txt; then
  save_dns=(--move /etc/resolv.conf:/etc/resolv.conf.aco-base)
  restore_dns=(--move /etc/resolv.conf.aco-base:/etc/resolv.conf)
fi

customize=(virt-customize)
if [[ $chroot == 1 ]]; then
  customize=(bash "$here/chroot-customize.sh" "$disk")
  if [[ $work_format == raw ]]; then customize+=(--in-place-raw); fi
fi
customize+=(--memsize 4096 --format "$work_format" -a "$disk" --network)
setup_args=(
  --run-command 'f=/usr/lib/os-release.debian; test -f $f || f=/etc/os-release; . $f && test "$ID:$VERSION_ID:$(dpkg --print-architecture)" = debian:13:amd64'
  "${save_dns[@]}"
  --upload build-resolv.conf:/etc/resolv.conf
  --mkdir /etc/pac --mkdir /opt/pac/bin
  --upload image-version:/etc/pac/image-version
  --upload image-runtime.sha256:/etc/pac/image-runtime.sha256
  --upload "$here/bootstrap.sh:/opt/pac/bin/aco-activate"
)
bake_args=(
  # WhiteSur probes the network before installing missing tools.
  # Install its build dependencies from Debian before baking the guest.
  --run-command 'export DEBIAN_FRONTEND=noninteractive; apt-get -o Acquire::Retries=3 update && apt-get -o Acquire::Retries=3 install -y --no-install-recommends sassc libglib2.0-dev-bin libxml2-utils'
  --run-command "PAC_BOOTSTRAP_PHASE=bake PAC_BAKE_INCLUDE_CHROME=$include_chrome PAC_BAKE_INCLUDE_HARNESS_CLIS=$include_harness_clis bash /opt/pac/bin/aco-activate"
)
# Base packages and CLIs only need the verified installer. While the raw
# staging disk is mounted, independent workers can fetch and verify the apps.
# Never let two writers mount the disk, or copy partially downloaded archives.
if [[ $work_format == raw ]]; then
  phase "install base packages and CLIs"
  "${customize[@]}" "${setup_args[@]}" "${bake_args[@]}" --no-logfile &
  bake_pid=$!
  setup_args=()
  bake_args=()
fi

if [[ $include_apps == 1 ]]; then
  # Start the largest downloads first. The release inventory stays in catalog order.
  LC_ALL=C sort -t $'\t' -k4,4nr preload-list.tsv |
  while IFS=$'\t' read -r slug image sha size; do
    [[ $slug =~ ^[a-z0-9._-]+$ && $sha =~ ^[0-9a-f]{64}$ && $size =~ ^[1-9][0-9]*$ ]] || die "invalid app image entry: $slug"
    target="preloaded-images/${slug}-${sha:0:12}.tar.gz"
    printf '%s\0' "$sha" "$size" "https://www.pac.computer/app-center/${sha}.tar.gz" "$target"
  done | xargs -0 -r -P 4 -n 4 bash "$here/qcow2-fetch.sh"
  wait "$compose_pid"
  cp preload-list.tsv release/preloaded-apps.txt
  phase "verified $(wc -l <preload-list.tsv) preloads"
  if [[ $compact == 1 ]]; then
    echo "Packing preloaded applications with shared layers and files"
    python3 -I -B "$here/pack-preloads.py" preloaded-images release/preloaded-apps.txt \
      preloaded-images/apps.tsv preloaded-images/apps.json |
      zstd -q -T2 --long=26 -9 -c >preloaded-images/apps.zst
    (
      cd preloaded-images
      zstd -q -dc apps.zst | python3 -I -B "$here/restore-preloads.py" apps.json >/dev/null
      sha256sum apps.zst apps.tsv apps.json >apps.sha256
    )
    cp preloaded-images/apps.tsv release/preloaded-configs.tsv
    rm -f -- preloaded-images/*.tar.gz
    du -h preloaded-images/apps.zst
  fi
fi

# The dev browser is the exact build ACO would otherwise download on first use.
if [[ $include_chrome == 1 ]]; then
  wait "$browser_pid"
  cp preview-browser/version release/preview-browser.txt
fi

{
  printf '#!/bin/bash\nset -euo pipefail\n'
  printf 'INCLUDE_DESKTOP=%q\nCOMPACT=%q\n' "$include_desktop" "$compact"
  printf 'INCLUDE_CHROME=%q\nINCLUDE_EVEROS=%q\nINCLUDE_APPS=%q\nINCLUDE_HARNESS_CLIS=%q\n' \
    "$include_chrome" "$include_everos" "$include_apps" "$include_harness_clis"
  cat <<'EOF'
v=$(cat /etc/pac/image-version)
dest=/opt/pac/runtime/$v
mkdir -p "$dest"
tar --zstd --no-same-owner -xf /opt/pac/runtime.tar.zst -C "$dest" --strip-components=1
(cd "$dest" && test -s .pac-index && sha256sum --check --status <.pac-index)
test -x "$dest/t3"
command -v ssh-keyscan >/dev/null
# The first heartbeat installs these helpers from the archive, even when the
# factory disk was baked later. A mismatched archive would silently undo fixes.
for pair in PACWEB:pac-web AGENT:aco-updater PACCONN:pac-connection PACNET:pac-network; do
  awk -v tag="${pair%:*}" '
    $0 ~ ("<<'\''" tag "'\''$") { inside=1; next }
    inside && $0 == tag { exit }
    inside { print }
  ' /opt/pac/bin/aco-activate | cmp -s - "$dest/pac-system/bin/${pair#*:}" || {
    echo "ACO $v carries a different ${pair#*:}. Build the matching runtime archive first." >&2
    exit 1
  }
done
sha256sum "$dest/.pac-index" /opt/pac/bin/pac-node > /etc/pac/image-integrity.sha256
chown root:root /opt/pac/bin/aco-activate
chmod 0700 /opt/pac/bin/aco-activate
"$dest/t3" --version
if [[ $INCLUDE_CHROME == 1 ]]; then
  command -v google-chrome-stable >/dev/null
  browsers=/home/pac/.t3/tools/chrome-headless-shell/linux64
  chmod -R a+rX /opt/pac/preview-browser
  runuser -u pac -- mkdir -p "$browsers"
  runuser -u pac -- cp -r "/opt/pac/preview-browser/$(cat /opt/pac/preview-browser/version)" "$browsers/"
  rm -rf /opt/pac/preview-browser
fi
if [[ $INCLUDE_DESKTOP == 1 ]]; then
  bash /opt/pac/desktop-apps-stage/install.sh
  rm -rf /opt/pac/desktop-apps-stage
  sha256sum /opt/pac/desktop-apps/*.py /opt/pac/desktop-apps/ffmpeg.svg /opt/pac/desktop-apps/wallpapers/*.jpg /usr/local/bin/pcmanfm \
    /etc/sudoers.d/83-pac-desktop-apps \
    /usr/local/share/applications/pac-software.desktop >> /etc/pac/image-integrity.sha256
  /opt/pac/desktop-apps/manager.py list > /opt/pac/desktop-apps.json
fi
if [[ $INCLUDE_HARNESS_CLIS == 1 ]]; then
  # The installer requires each binary. The first boot exercises them as pac.
  test -s /opt/pac/harness-clis.txt
  cat /opt/pac/harness-clis.txt
  rm -rf /home/pac/.cache/claude /home/pac/.npm/_cacache
fi
if [[ $INCLUDE_EVEROS == 1 ]]; then
  component="$dest/pac-system/everos"
  test -s "$component/SHA256SUMS"
  mkdir -p /var/tmp/uv-cache
  chown pac:pac /var/tmp/uv-cache
  runuser -u pac -- env HOME=/home/pac TMPDIR=/var/tmp UV_CACHE_DIR=/var/tmp/uv-cache \
    bash "$component/install.sh" "$(sha256sum "$component/SHA256SUMS" | cut -d' ' -f1)"
  rm -rf /var/tmp/uv-cache /home/pac/.cache/uv
  installed=/home/pac/.local/share/aco-components/everos/current
  test -x "$installed/.venv/bin/python"
  test -s "$installed/.pac-ready"
  test -s "$installed/bridge.py"
  test ! -e /home/pac/.t3/pac/everos
fi
if [[ $INCLUDE_APPS == 1 ]]; then
  chown root:root /opt/pac/default-apps.txt
  chmod 0644 /opt/pac/preloaded-apps.txt /opt/pac/default-apps.txt
  sha256sum /opt/pac/preloaded-apps.txt /opt/pac/default-apps.txt >> /etc/pac/image-integrity.sha256
  chown -R root:root /opt/pac/design-agents
  chmod 0755 /opt/pac/design-agents
  chmod 0644 /opt/pac/design-agents/*
  sha256sum /opt/pac/design-agents/* >> /etc/pac/image-integrity.sha256
  chown -R root:root /opt/pac/preloaded-images
  chown root:root /opt/pac/bin/pac-docker-preload /etc/systemd/system/pac-docker-preload.service
  chmod 0755 /opt/pac/bin/pac-docker-preload
  chmod 0644 /etc/systemd/system/pac-docker-preload.service
  systemctl enable pac-docker-preload.service
  if [[ $COMPACT == 1 ]]; then
    command -v zstd >/dev/null
    chown root:root /opt/pac/bin/restore-preloads.py
    chmod 0644 /opt/pac/bin/restore-preloads.py
    sha256sum /opt/pac/bin/restore-preloads.py /opt/pac/bin/pac-docker-preload >> /etc/pac/image-integrity.sha256
    (cd /opt/pac/preloaded-images && sha256sum --check --status apps.sha256 && test -s apps.tsv)
  else
    compgen -G '/opt/pac/preloaded-images/*.tar.gz' >/dev/null
  fi
fi
chown root:root /etc/pac/image-version /etc/pac/image-runtime.sha256 \
  /opt/pac/bin/aco-enroll /opt/pac/bin/pac-node \
  /etc/systemd/system/aco-enroll.{service,timer,path}
chmod 0644 /etc/pac/image-version /etc/pac/image-runtime.sha256 \
  /etc/systemd/system/aco-enroll.{service,timer,path}
chmod 0755 /opt/pac/bin/aco-enroll /opt/pac/bin/pac-node
sha256sum /opt/pac/bin/aco-activate /opt/pac/bin/aco-enroll \
  /etc/systemd/system/aco-enroll.{service,timer,path} >> /etc/pac/image-integrity.sha256
# Unbound disks otherwise show only a Linux login prompt. This message is public.
install -d -m 0755 /etc/issue.d
cat > /etc/issue.d/90-aco.issue <<'ACOISSUE'
ACO setup is pending. No console login is required.
PAC order: check progress at https://www.pac.computer/computers
Imported QCOW2: ask your provider for per-instance PAC enrollment via cloud-init.
Help: https://www.pac.computer/guide#qcow2  Never share enrollment credentials.

ACOISSUE
chmod 0644 /etc/issue.d/90-aco.issue
systemctl enable aco-enroll.timer aco-enroll.path
passwd -l root
# Only factory content goes on the disk. Cloud-init creates host keys on boot.
test ! -e /etc/pac/agent.env && test ! -e /etc/pac/runtime.env || exit 1
test ! -e /etc/pac/enrollment.json && test ! -e /etc/pac/enrollment-pending.json || exit 1
test ! -e /etc/pac/enrollment-registered && test ! -e /var/lib/pac-node || exit 1
test ! -s /home/pac/.ssh/authorized_keys
rm -f /opt/pac/runtime.tar.zst /etc/ssh/ssh_host_* /var/log/pac-bootstrap.log
apt-get clean
# Builder-specific package lists are refreshed before every new app installation.
if [[ $COMPACT == 1 ]]; then rm -rf -- /var/lib/apt/lists/*; fi
cloud-init clean --logs --seed --machine-id
# Inside virt-customize (no running systemd PID 1), cloud-init's uses_systemd()
# is false and deletes /etc/machine-id instead of writing "uninitialized".
# Restore "uninitialized" (0444) so early-boot systemd can bind-mount a fresh
# machine ID on a read-only rootfs and commit it on first boot.
printf 'uninitialized\n' > /etc/machine-id
chmod 0444 /etc/machine-id
rm -f /var/lib/dbus/machine-id
ln -s /etc/machine-id /var/lib/dbus/machine-id
dpkg-query -W > /opt/pac/image-packages.tsv
EOF
} > finish

extra_args=()
if [[ $include_chrome == 1 ]]; then
  extra_args+=(--copy-in preview-browser:/opt/pac)
fi
if [[ $include_desktop == 1 ]]; then
  wait "$wallpapers_pid"
  extra_args+=(--mkdir /opt/pac/desktop-apps-stage --copy-in wallpapers:/opt/pac/desktop-apps-stage)
  for file in install.sh manager.py settings.py portable.py desktop.py ffmpeg.svg pac-software.desktop; do
    extra_args+=(--upload "$here/desktop-apps/$file:/opt/pac/desktop-apps-stage/$file")
  done
fi
if [[ $include_apps == 1 ]]; then
  extra_args+=(
    --copy-in preloaded-images:/opt/pac
    --upload release/preloaded-apps.txt:/opt/pac/preloaded-apps.txt
    --upload "$here/default-apps.txt:/opt/pac/default-apps.txt"
    --copy-in design-agents:/opt/pac
    --upload "$here/pac-docker-preload:/opt/pac/bin/pac-docker-preload"
    --upload "$here/pac-docker-preload.service:/etc/systemd/system/pac-docker-preload.service"
  )
  if [[ $compact == 1 ]]; then
    extra_args+=(--upload "$here/restore-preloads.py:/opt/pac/bin/restore-preloads.py")
  fi
  bash "$here/design-agents/install.sh" --stage design-agents
fi

if [[ $work_format == raw ]]; then wait "$bake_pid"; fi
phase "customize (chroot=$chroot, format=$work_format)"
"${customize[@]}" "${setup_args[@]}" "${extra_args[@]}" "${bake_args[@]}" \
  --upload runtime-linux-x64.tar.zst:/opt/pac/runtime.tar.zst \
  --upload pac-node-linux-amd64:/opt/pac/bin/pac-node \
  --upload "$here/aco-enroll:/opt/pac/bin/aco-enroll" \
  --upload "$here/aco-enroll.service:/etc/systemd/system/aco-enroll.service" \
  --upload "$here/aco-enroll.timer:/etc/systemd/system/aco-enroll.timer" \
  --upload "$here/aco-enroll.path:/etc/systemd/system/aco-enroll.path" \
  --upload finish:/tmp/aco-finish \
  --run-command 'bash /tmp/aco-finish && rm -f /tmp/aco-finish' \
  --delete /etc/resolv.conf "${restore_dns[@]}" --no-logfile
# These private staging copies are already inside the guest. Leave room for compression.
rm -f -- runtime-linux-x64.tar.zst pac-node-linux-amd64
rm -rf -- preview-browser
if [[ $include_apps == 1 ]]; then
  rm -f -- preloaded-images/*.tar.gz preloaded-images/apps.zst
fi
name="aco-$version-debian-13-amd64.qcow2"
phase "sparsify"
virt-sparsify --format "$work_format" --in-place "$disk"
phase "export $encoding"
qemu-img convert -f "$work_format" -O qcow2 "${compression[@]}" "$disk" "release/$name"
du -h "release/$name"
qemu-img check -f qcow2 "release/$name"
qemu-img info --output=json -f qcow2 "release/$name" | jq -e --argjson sectors "$total_sectors" '
  .format == "qcow2" and .["virtual-size"] == $sectors * 512 and
  (has("backing-filename") or .["format-specific"].data["data-file"] or .snapshots | not)' >/dev/null
phase "verify standalone disk and boot both overlays"
# All readers use the same immutable output. Keep the source until compare
# succeeds and publish nothing until every check, including both boots, passes.
qemu-img compare -f "$work_format" -F qcow2 "$disk" "release/$name" &
compare_pid=$!
(cd release && sha256sum "./$name" >../disk.sha256) &
hash_pid=$!
df -h "$stage"
PAC_QCOW2_COMPACT="$compact" \
PAC_QCOW2_INCLUDE_CHROME="$include_chrome" \
PAC_QCOW2_INCLUDE_DESKTOP_APPS="$include_desktop" \
PAC_QCOW2_INCLUDE_EVEROS="$include_everos" \
PAC_QCOW2_INCLUDE_APPS="$include_apps" \
PAC_QCOW2_INCLUDE_HARNESS_CLIS="$include_harness_clis" \
  bash "$here/test/qcow2-boot.sh" "release/$name" &
boot_pid=$!
# One read-only appliance for the factory checks and inventories. Booting libguestfs
# for each file takes over a minute on builders without hardware virtualization.
{
  echo 'download /etc/pac/image-version factory-version'
  echo 'download /etc/machine-id factory-machine-id'
  echo 'ls /etc/ssh'
  echo 'download /opt/pac/image-packages.tsv release/packages.tsv'
  if [[ $include_apps == 1 ]]; then
    echo 'download /opt/pac/preloaded-apps.txt factory-preloads'
  fi
  if [[ $include_desktop == 1 ]]; then
    echo 'download /opt/pac/desktop-apps.json release/desktop-apps.json'
  fi
  if [[ $include_harness_clis == 1 ]]; then
    echo 'download /opt/pac/harness-clis.txt release/harness-clis.txt'
  fi
} | guestfish --ro --format=qcow2 -a "release/$name" -m /dev/sda1 >factory-ssh-files
[[ $(<factory-version) == "$version" ]] || die "factory image version mismatch"
machine_id=$(<factory-machine-id)
[[ -z $machine_id || $machine_id == uninitialized ]] || die "factory disk contains a machine ID"
[[ $(<factory-ssh-files) != *ssh_host_* ]] || die "factory disk contains host keys"
if [[ $include_apps == 1 ]]; then
  cmp release/preloaded-apps.txt factory-preloads || die "factory preload manifest mismatch"
fi
wait "$compare_pid"
rm -f -- "$disk"
wait "$hash_pid"
phase "disk comparison, SHA256 and factory inventory passed"
wait "$boot_pid"
phase "boot checks passed"
{
  printf 'debian_capability_checks=1\n'
  printf 'qcow2_encoding=%s\n' "$encoding"
  printf 'base_sha512=%s\nruntime_manifest_sha256=%s\nbootstrap_sha256=%s\n' "$base_sha512" "$manifest_sha" \
    "$(sha256sum "$here/bootstrap.sh" | cut -d' ' -f1)"
  printf 'include_desktop_apps=%s\ncompact=%s\n' "$include_desktop" "$compact"
  printf 'include_chrome=%s\ninclude_everos=%s\ninclude_apps=%s\ninclude_harness_clis=%s\ndisk_size=%s\n' \
    "$include_chrome" "$include_everos" "$include_apps" "$include_harness_clis" "$disk_size"
  [[ -n $app_catalog_sha ]] && printf 'app_catalog_sha256=%s\n' "$app_catalog_sha"
} >release/build-inputs.txt
mv aco-component-sources.tar.gz release/
cp "$here/QCOW2.md" release/
(
  cd release
  for file in ./*; do
    if [[ $file == "./$name" ]]; then cat ../disk.sha256; else sha256sum "$file"; fi
  done >../SHA256SUMS
  mv ../SHA256SUMS .
)
mv -Tn release "$out"
[[ ! -e release ]] || die "output appeared during build"
phase "Unsigned release candidate: $out"
