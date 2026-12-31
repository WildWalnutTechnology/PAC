package screenrtc

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

func configureHelper(cmd *exec.Cmd) {
	root := os.Getenv("SystemRoot")
	cmd.Dir = filepath.Dir(cmd.Path)
	cmd.Env = []string{"SystemRoot=" + root, "PATH=" + filepath.Join(root, "System32"), "TEMP=" + os.TempDir(), "TMP=" + os.TempDir()}
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}
