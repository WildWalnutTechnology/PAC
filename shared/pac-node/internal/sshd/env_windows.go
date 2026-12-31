package sshd

import (
	"os/exec"
	"syscall"

	"github.com/wuzihuang/pac/pac-node/internal/userenv"
)

func shellCommand(ue userenv.Env, command string, login bool) *exec.Cmd {
	if login {
		return exec.Command(ue.Shell)
	}
	return exec.Command(ue.Shell, "/C", command)
}

func makeScreenCommand(path string, args []string) *exec.Cmd {
	cmd := exec.Command(path, args...)
	// A console window opening between a screenshot and a click would steal focus.
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd
}
