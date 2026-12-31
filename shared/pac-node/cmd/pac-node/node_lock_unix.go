//go:build !windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
)

func lockNodeFile(path string) (func(), error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil, errNodeBusy
		}
		return nil, err
	}
	// A sudo invocation must leave both locks accessible to the node's owner,
	// even if enrollment or service startup subsequently fails.
	if os.Geteuid() == 0 {
		st, err := os.Stat(dir)
		if err != nil {
			f.Close()
			return nil, err
		}
		owner := st.Sys().(*syscall.Stat_t)
		if owner.Uid != 0 {
			info, err := f.Stat()
			if err != nil || !info.Mode().IsRegular() || info.Sys().(*syscall.Stat_t).Nlink != 1 {
				f.Close()
				return nil, errors.New("invalid device lock file")
			}
			if err := f.Chown(int(owner.Uid), int(owner.Gid)); err != nil {
				f.Close()
				return nil, err
			}
		}
	}
	return func() {
		_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
		_ = f.Close()
	}, nil
}
