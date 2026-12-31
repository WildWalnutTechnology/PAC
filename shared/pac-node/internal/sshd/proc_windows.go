package sshd

import (
	"errors"
	"os/exec"
	"strconv"
)

func detach(cmd *exec.Cmd) {}

func signalGroup(p *process, name string) bool {
	if name != "KILL" && name != "TERM" && name != "INT" {
		return false
	}
	hangup(p)
	return true
}

func hangup(p *process) {
	if p.tty != nil {
		p.tty.Close()
		return
	}
	select {
	case <-p.exited:
		return
	default:
	}
	exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(p.cmd.Process.Pid)).Run()
	p.cmd.Process.Kill()
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	return 1
}
