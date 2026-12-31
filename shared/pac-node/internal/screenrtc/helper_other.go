//go:build !windows

package screenrtc

import (
	"os"
	"os/exec"
)

func configureHelper(cmd *exec.Cmd) {
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + os.Getenv("HOME"), "TMPDIR=" + os.TempDir()}
}
