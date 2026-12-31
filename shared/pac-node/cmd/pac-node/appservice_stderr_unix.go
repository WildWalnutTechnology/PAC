//go:build unix

package main

import (
	"os"

	"golang.org/x/sys/unix"
)

// redirectStderr 把进程的标准错误（fd 2）重定向到日志文件，这样 Go runtime 的 panic 输出也会落进日志。
func redirectStderr(f *os.File) error {
	if f == nil {
		return nil
	}
	fd := int(f.Fd())
	if fd == 2 {
		return nil
	}
	return unix.Dup2(fd, 2)
}
