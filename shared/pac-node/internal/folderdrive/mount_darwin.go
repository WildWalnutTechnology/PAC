package folderdrive

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"

	"golang.org/x/sys/unix"
)

const webDAV = "/sbin/mount_webdav"

func SystemMount() Mount {
	if st, err := os.Stat(webDAV); err != nil || !st.Mode().IsRegular() || st.Mode()&0111 == 0 {
		return nil
	}
	return mountMac
}

// Inspect the cached mount table. Statfs on the mounted path can require a
// network round trip to a server that has already been revoked.
func mountedWebDAV(point string) (unix.Fsid, bool) {
	count, err := unix.Getfsstat(nil, unix.MNT_NOWAIT)
	if err == nil && count > 0 && count < 65536 {
		all := make([]unix.Statfs_t, count+8)
		n, err := unix.Getfsstat(all, unix.MNT_NOWAIT)
		if err == nil && n > 0 && n <= len(all) {
			for i := range all[:n] {
				entry := &all[i]
				if unix.ByteSliceToString(entry.Mntonname[:]) == point && unix.ByteSliceToString(entry.Fstypename[:]) == "webdav" {
					return entry.Fsid, true
				}
			}
		}
	}
	return unix.Fsid{}, false
}

func mountMac(ctx context.Context, endpoint string) (string, func(), error) {
	point, err := os.MkdirTemp("", "PAC-Drive-")
	if err != nil {
		return "", nil, ErrDenied
	}
	canonical, err := filepath.EvalSymlinks(point)
	if err != nil {
		os.Remove(point)
		return "", nil, ErrDenied
	}
	point = canonical
	// -S suppresses credential dialogs and disconnects if the local endpoint disappears.
	command := exec.CommandContext(ctx, webDAV, "-S", "-v", "PAC", "-o", "rdonly,nosuid,nodev,noexec", endpoint, point)
	if err := command.Run(); err != nil {
		os.Remove(point)
		return "", nil, ErrDenied
	}
	original, ok := mountedWebDAV(point)
	if !ok {
		os.Remove(point)
		return "", nil, ErrDenied
	}
	return "PAC", func() {
		if current, ok := mountedWebDAV(point); ok && current == original {
			_ = unix.Unmount(point, unix.MNT_FORCE)
		}
		_ = os.Remove(point)
	}, nil
}
