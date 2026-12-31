//go:build !windows

package wsrpc

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const shell = "/bin/sh"

func privateJobDir(dir os.FileInfo) bool {
	stat, ok := dir.Sys().(*syscall.Stat_t)
	return ok && int(stat.Uid) == os.Geteuid() && dir.Mode().Perm()&0077 == 0
}

func buildShellCommand(command, exitFile string) (*exec.Cmd, error) {
	cmd := exec.Command(shell, "-lc", command)
	if exitFile != "" {
		// The SSH server may hang up ws-rpc before Wait returns. Record the
		// exit in the job's own process group, even for "exit" or "exec".
		// Pass a private descriptor, never the receipt path in argv. The
		// inner shell running the user command does not inherit the fd.
		file, err := os.OpenFile(exitFile, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
		if err != nil {
			return nil, err
		}
		cmd = exec.Command(shell, "-c", `/bin/sh -lc "$1" 3>&-; rc=$?; printf '%s\n' "$rc" >&3; exit "$rc"`, shell, command)
		cmd.ExtraFiles = []*os.File{file}
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return cmd, nil
}

func readShellExit(path string) (int, int64, bool) {
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 || data[len(data)-1] != '\n' {
		return 0, 0, false
	}
	code, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || code < 0 || code > 255 {
		return 0, 0, false
	}
	info, err := os.Stat(path)
	if err != nil {
		return 0, 0, false
	}
	return code, info.ModTime().UnixMilli(), true
}

func killProcessGroup(pid int) error {
	if pid <= 0 {
		return nil
	}
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	go func() {
		time.Sleep(2 * time.Second)
		_ = syscall.Kill(-pid, syscall.SIGKILL)
	}()
	return nil
}

func isProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}
