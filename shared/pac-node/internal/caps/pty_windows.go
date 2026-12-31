package caps

import (
	"errors"
	"os/exec"
)

// Windows 上交互式终端（ConPTY）还没做；exec.stream 用管道照常可用。
func ptySupported() bool { return false }

func startPTY(cmd *exec.Cmd, cols, rows uint16) (ptyHandle, error) {
	return nil, errors.New("pty is not supported on windows")
}

func signalProcess(cmd *exec.Cmd, name string) {
	if cmd.Process != nil && (name == "INT" || name == "TERM" || name == "KILL") {
		killProcessGroup(cmd)
	}
}

func exitSignal(ee *exec.ExitError) string { return "" }
