//go:build !windows

package sshd

import (
	"os/exec"
	"path/filepath"

	"github.com/wuzihuang/pac/pac-node/internal/userenv"
)

// shellCommand：登录 shell 的 argv[0] 以 - 开头（和 OpenSSH 一样）；命令是 <shell> -c <命令>。
func shellCommand(ue userenv.Env, command string, login bool) *exec.Cmd {
	if login {
		cmd := exec.Command(ue.Shell)
		cmd.Args = []string{"-" + filepath.Base(ue.Shell)}
		return cmd
	}
	return exec.Command(ue.Shell, "-c", command)
}

func makeScreenCommand(path string, args []string) *exec.Cmd {
	return exec.Command(path, args...)
}
