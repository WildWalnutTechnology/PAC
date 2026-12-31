//go:build unix

package screen

import (
	"errors"
	"os"
	"syscall"
)

const oNoFollow = syscall.O_NOFOLLOW

// ownedPrivate：属于本用户，别人不能写；file 为真时还要求别人不能读（0600）。
func ownedPrivate(st os.FileInfo, file bool) bool {
	sys, ok := st.Sys().(*syscall.Stat_t)
	if !ok || int(sys.Uid) != os.Geteuid() {
		return false
	}
	if file {
		return st.Mode().Perm()&0o077 == 0
	}
	return st.Mode().Perm()&0o022 == 0
}

// lockGrantFile 在读改写授权文件期间独占同目录的锁文件，挡住另一个进程同时记住或撤销。
func lockGrantFile(path string) (func(), error) {
	f, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, err
	}
	for {
		err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX)
		if errors.Is(err, syscall.EINTR) {
			continue
		}
		if err != nil {
			f.Close()
			return nil, err
		}
		break
	}
	return func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN); f.Close() }, nil
}
