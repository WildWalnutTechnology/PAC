//go:build !darwin && !windows

package direct

import (
	"context"
	"io"
	"os/exec"
)

func StartScreenCommand(_ context.Context, cmd *exec.Cmd, _ RTCIssuer, _ bool) error {
	return cmd.Start()
}

func openRTCPipe() (io.ReadWriteCloser, bool) { return nil, false }
