package main

import (
	"errors"
	"os"
	"path/filepath"
	"time"
)

const (
	// shareLockFresh bounds a request left behind by a killed process.
	shareLockFresh = 10 * time.Second
	// sshd kills a hung-up command after two seconds, so decide well before that.
	shareLockWait = time.Second
	shareLockPoll = 25 * time.Millisecond
)

// A replaced session that promised to lock this device passes that promise to its
// replacement through a file. Removing the file claims it, so exactly one process does.
func shareLockPath() (string, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(cache, "com.personalagentcomputer.pac-node")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return filepath.Join(dir, "screen-share.lock-on-end"), nil
}

// handOffShareLock must run while the old session still holds its slot.
func handOffShareLock() error {
	path, err := shareLockPath()
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	return f.Close()
}

// takeShareLock reports whether the caller now has to lock the device at the end.
func takeShareLock() bool {
	path, err := shareLockPath()
	if err != nil {
		return false
	}
	info, err := os.Lstat(path)
	if err != nil || os.Remove(path) != nil {
		return false
	}
	return time.Since(info.ModTime()).Abs() < shareLockFresh
}

// settleShareLock locks the device when no replacement took over the promise.
func settleShareLock(wait time.Duration, lock func() error) error {
	path, err := shareLockPath()
	if err != nil {
		return lock()
	}
	for deadline := time.Now().Add(wait); time.Now().Before(deadline); time.Sleep(shareLockPoll) {
		if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
			return nil
		}
	}
	if takeShareLock() {
		return lock()
	}
	return nil
}
