package direct

import (
	"context"
	"io"
	"net"
	"os"
	"os/exec"
	"syscall"

	"golang.org/x/sys/unix"
)

func init() {
	// Never inherit this capability in a grandchild (e.g. clipboard or SDK
	// helper). The screen host explicitly creates a new pipe for its child.
	if mode := os.Getenv(EnvRTCPipe); mode == "1" || mode == "2" {
		unix.CloseOnExec(3)
	}
}

// Each direct session has a separate anonymous socket. Only the local child
// holding FD 3 can request the grant. Its stdin belongs to the remote peer.
func StartScreenCommand(ctx context.Context, cmd *exec.Cmd, issue RTCIssuer, renewable bool) error {
	if issue == nil {
		return cmd.Start()
	}
	if len(cmd.ExtraFiles) != 0 {
		return errRTC
	}
	syscall.ForkLock.RLock()
	fds, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM, 0)
	if err == nil {
		unix.CloseOnExec(fds[0])
		unix.CloseOnExec(fds[1])
	}
	syscall.ForkLock.RUnlock()
	if err != nil {
		return errRTC
	}
	parent := os.NewFile(uintptr(fds[0]), "screen-rtc-parent")
	child := os.NewFile(uintptr(fds[1]), "screen-rtc-child")
	defer child.Close()
	conn, err := net.FileConn(parent)
	parent.Close()
	if err != nil {
		return errRTC
	}
	cmd.ExtraFiles = []*os.File{child}
	version := "1"
	if renewable {
		version = "2"
	}
	cmd.Env = append(cmd.Environ(), EnvRTCPipe+"="+version)
	if err := cmd.Start(); err != nil {
		conn.Close()
		return err
	}
	go serveRTCPipe(ctx, conn, issue, renewable)
	return nil
}

func openRTCPipe() (io.ReadWriteCloser, bool) {
	mode := os.Getenv(EnvRTCPipe)
	if mode != "1" && mode != "2" {
		return nil, false
	}
	_ = os.Unsetenv(EnvRTCPipe)
	f := os.NewFile(3, "screen-rtc-child")
	conn, err := net.FileConn(f)
	f.Close()
	if err != nil {
		return nil, false
	}
	return conn, mode == "2"
}
