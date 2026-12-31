package caps

import (
	"os/exec"
	"strconv"
	"strings"
)

func stringsReader(s string) *strings.Reader { return strings.NewReader(s) }

func setProcessGroup(cmd *exec.Cmd) {}

func killProcessGroup(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	// 结束整棵进程树。
	exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid)).Run()
	cmd.Process.Kill()
}
