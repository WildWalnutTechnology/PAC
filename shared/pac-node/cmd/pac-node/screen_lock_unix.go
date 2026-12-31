//go:build !windows

package main

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// Local and linked Agents reach the same switch from independent processes. Never queue
// an old click behind another command. The OS releases the lock even if the process dies.
func claimAgentScreen(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil, screen.Errorf(screen.CodeScreenBusy, "another Agent is using this screen")
		}
		return nil, err
	}
	return func() { f.Close() }, nil
}
