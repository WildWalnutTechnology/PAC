//go:build !windows

package caps

import (
	"os"
	"os/exec"
	"sync"
	"syscall"

	"github.com/creack/pty"
)

func ptySupported() bool { return true }

type unixPTY struct {
	*os.File
	mu     sync.Mutex
	closed bool
}

// Resize 和 Close 互斥：Setsize 要读文件描述符，关闭时不能同时用。
func (p *unixPTY) Resize(cols, rows uint16) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return os.ErrClosed
	}
	return pty.Setsize(p.File, &pty.Winsize{Cols: cols, Rows: rows})
}

func (p *unixPTY) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil
	}
	p.closed = true
	return p.File.Close()
}

func startPTY(cmd *exec.Cmd, cols, rows uint16) (ptyHandle, error) {
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: cols, Rows: rows})
	if err != nil {
		return nil, err
	}
	return &unixPTY{File: f}, nil
}

var signals = map[string]syscall.Signal{"INT": syscall.SIGINT, "TERM": syscall.SIGTERM, "KILL": syscall.SIGKILL, "HUP": syscall.SIGHUP, "QUIT": syscall.SIGQUIT}

// signalProcess 给命令的进程组发信号（pty 时子进程是会话首进程，进程组号就是它的 pid）。
func signalProcess(cmd *exec.Cmd, name string) {
	sig, ok := signals[name]
	if !ok || cmd.Process == nil {
		return
	}
	if syscall.Kill(-cmd.Process.Pid, sig) != nil {
		cmd.Process.Signal(sig)
	}
}

func exitSignal(ee *exec.ExitError) string {
	if ws, ok := ee.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return ws.Signal().String()
	}
	return ""
}
