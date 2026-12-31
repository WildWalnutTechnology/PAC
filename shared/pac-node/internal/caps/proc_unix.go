//go:build !windows

package caps

import (
	"os/exec"
	"strings"
	"syscall"
)

func stringsReader(s string) *strings.Reader { return strings.NewReader(s) }

// setProcessGroup 让命令在自己的进程组里跑，取消时可以连子进程一起结束。
func setProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func killProcessGroup(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	cmd.Process.Kill()
}
