//go:build windows

package wsrpc

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"

	"golang.org/x/sys/windows"
)

const shell = "cmd.exe"

func privateJobDir(os.FileInfo) bool { return true } // The user's Windows TEMP directory uses ACLs.

func buildShellCommand(command, _ string) (*exec.Cmd, error) {
	cmd := exec.Command(shell)
	// cmd.exe does not implement CommandLineToArgvW's backslash escaping.
	// /S /C strips only our enclosing quotes, preserving quoted paths and &&.
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP,
		CmdLine:       shell + ` /D /S /C "` + command + `"`,
	}
	return cmd, nil
}

// A detached Windows session may be terminated as a tree, without a final wait.
func readShellExit(string) (int, int64, bool) { return 0, 0, false }

func killProcessGroup(pid int) error {
	if pid <= 0 {
		return nil
	}
	return exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(pid)).Run()
}

func isProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	status, err := windows.WaitForSingleObject(h, 0)
	return err == nil && status == uint32(windows.WAIT_TIMEOUT)
}
