#!/bin/bash
# Mount a private staging disk and run the installation natively on an isolated x86_64 builder.
# usage: chroot-customize.sh IMAGE [--in-place-raw] [virt-customize options]
set -euo pipefail
die() { echo "chroot-customize: $*" >&2; exit 1; }
image=$(realpath -e "$1"); shift
[[ $EUID == 0 && $(uname -m) == x86_64 ]] || die "run as root on x86_64"
raw="$image.raw" root="$image.root" loops=()
if [[ ${1:-} == --in-place-raw ]]; then
  [[ -f $image && $image == *.raw ]] || die "expected a raw staging file"
  raw=$image
  shift
fi
cleanup() {
  local loop status=$?
  trap - EXIT
  for path in run dev/pts dev/shm dev sys proc boot/efi ""; do
    if mountpoint -q "$root/$path"; then umount "$root/$path" || umount -l "$root/$path"; fi
  done
  for loop in "${loops[@]}"; do losetup -d "$loop" 2>/dev/null || true; done
  rmdir "$root" 2>/dev/null || true
  if [[ $raw != "$image" ]]; then rm -f -- "$raw"; fi
  exit "$status"
}
trap cleanup EXIT
if [[ $raw != "$image" ]]; then qemu-img convert -f qcow2 -O raw "$image" "$raw"; fi
mkdir "$root"
# Whole-disk loop devices show no partition nodes in a container, so each partition gets its own.
attach() { # partition number
  local start size
  read -r start size < <(sfdisk -J "$raw" | jq -r --arg n "$1" '.partitiontable |
    .sectorsize as $s | .partitions[] | select(.node | endswith($n)) | select((.node | ltrimstr($disk)) == $n) |
    "\(.start * $s) \(.size * $s)"' --arg disk "$raw")
  [[ $start =~ ^[0-9]+$ && $size =~ ^[0-9]+$ ]] || die "partition $1 not found"
  losetup --find --show --offset "$start" --sizelimit "$size" "$raw"
}
loops+=("$(attach 1)"); mount "${loops[-1]}" "$root"
loops+=("$(attach 15)")
if ! mount "${loops[-1]}" "$root/boot/efi"; then
  # Minimal CI kernels omit VFAT. The bake only customizes the OS partition.
  # Verify the factory bootloader and fail any attempted writes to the mountpoint.
  mdir -i "${loops[-1]}" ::/EFI/BOOT/BOOTX64.EFI >/dev/null
  mount -t tmpfs -o ro,size=4k tmpfs "$root/boot/efi"
fi
mount -t proc proc "$root/proc"
mount -t sysfs -o ro sysfs "$root/sys"
mount -t tmpfs -o mode=755 tmpfs "$root/dev"
for node in null:1:3 zero:1:5 full:1:7 random:1:8 urandom:1:9 tty:5:0; do
  IFS=: read -r name major minor <<<"$node"
  mknod -m 666 "$root/dev/$name" c "$major" "$minor"
done
ln -s /proc/self/fd "$root/dev/fd"
ln -s /proc/self/fd/0 "$root/dev/stdin"; ln -s /proc/self/fd/1 "$root/dev/stdout"; ln -s /proc/self/fd/2 "$root/dev/stderr"
mkdir "$root/dev/pts" "$root/dev/shm"
mount -t devpts -o newinstance,ptmxmode=0666,mode=620,gid=5 devpts "$root/dev/pts"
ln -s pts/ptmx "$root/dev/ptmx"
mount -t tmpfs -o mode=1777 tmpfs "$root/dev/shm"
mount -t tmpfs -o mode=755 tmpfs "$root/run"
# The Debian mirrors sometimes leave pipelined HTTPS requests waiting for
# the 30 s connection timeout. Limit this change to the private mount.
if [[ $raw == "$image" ]]; then
  apt_conf=$(mktemp "$root/etc/apt/apt.conf.d/99aco-qcow2-XXXXXXXX")
  printf 'Acquire::https::Pipeline-Depth "0";\n' >"$apt_conf"
  chmod 0644 "$apt_conf"
fi
in_guest() {
  # Process 1 stays outside the chroot, as in the libguestfs appliance: systemctl then knows that it
  # works offline. The namespace ends everything a package may have started.
  env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 TERM=dumb \
    unshare --pid --fork --kill-child --mount --uts --ipc -- bash -c '
      set -e
      mount -t proc proc "$1/proc"
      # Kernel settings are shared with the build machine: the image must not change them.
      mount --bind "$1/proc/sys" "$1/proc/sys"
      mount -o remount,ro,bind "$1/proc/sys"
      chroot "$1" /bin/sh -c "$2"' _ "$root" "$1"
}
while (($#)); do
  case "$1" in
    --run-command) echo "+ ${2:0:160}"; in_guest "$2"; shift 2 ;;
    --upload) # Like virt-customize: to a file, or into a folder.
      from=${2%%:*} to="$root${2#*:}"
      [[ ! -d $to ]] || to="$to/$(basename "$from")"
      # New files belong to root and keep their permission bits.
      install -o root -g root -m "$(stat -c %a "$from")" "$from" "$to"; shift 2 ;;
    --copy-in) cp -r --preserve=mode,timestamps,links "${2%%:*}" "$root${2#*:}/"; shift 2 ;;
    --mkdir) mkdir -p "$root$2"; shift 2 ;;
    --move) mv -T "$root${2%%:*}" "$root${2#*:}"; shift 2 ;;
    --delete) rm -rf -- "${root:?}$2"; shift 2 ;;
    --memsize | --format | -a) shift 2 ;;
    --network | --no-logfile) shift ;;
    *) die "unsupported option $1" ;;
  esac
done
if [[ $raw == "$image" ]]; then rm -- "$apt_conf"; fi
sync
fstrim "$root" || true
for path in run dev/pts dev/shm dev sys proc boot/efi ""; do umount "$root/$path"; done
e2fsck -fp "${loops[0]}" || [[ $? == 1 ]]
if [[ $raw != "$image" ]]; then qemu-img convert -f raw -O qcow2 "$raw" "$image"; fi
