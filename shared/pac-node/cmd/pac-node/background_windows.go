package main

import (
	"context"
	"os/exec"
	"syscall"
)

// A hidden parent can still give a console program its own window.
func backgroundCommand(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: noWindow, HideWindow: true}
	return cmd
}
