//go:build !windows

package sshd

import (
	"errors"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
)

const ptySupported = true

type ptyFile struct {
	*os.File
	mu     sync.Mutex
	closed bool
}

func (*ptyFile) wait(cmd *exec.Cmd) int { return exitCode(cmd.Wait()) }

func (p *ptyFile) Resize(cols, rows uint32) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.closed {
		pty.Setsize(p.File, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	}
}

func (p *ptyFile) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil
	}
	p.closed = true
	return p.File.Close()
}

// startPTY 在新的终端里启动命令：命令是会话首进程，终端是它的控制终端。
func startPTY(cmd *exec.Cmd, cols, rows uint32) (*ptyFile, error) {
	ptmx, tty, err := pty.Open()
	if err != nil {
		return nil, err
	}
	defer tty.Close()
	pty.Setsize(ptmx, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	cmd.Env = append(cmd.Env, "SSH_TTY="+tty.Name())
	cmd.Stdin, cmd.Stdout, cmd.Stderr = tty, tty, tty
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		ptmx.Close()
		return nil, err
	}
	return &ptyFile{File: ptmx}, nil
}

// detach 让命令在自己的会话和进程组里跑，结束时可以连子进程一起收掉。
func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}

var signals = map[string]syscall.Signal{
	"HUP": syscall.SIGHUP, "INT": syscall.SIGINT, "QUIT": syscall.SIGQUIT, "KILL": syscall.SIGKILL,
	"TERM": syscall.SIGTERM, "USR1": syscall.SIGUSR1, "USR2": syscall.SIGUSR2,
}

func signalGroup(p *process, name string) bool {
	sig, ok := signals[name]
	if !ok || exited(p) {
		return false
	}
	return syscall.Kill(-p.cmd.Process.Pid, sig) == nil
}

// hangup 结束还在跑的命令和它的进程组：先 SIGHUP，两秒后还没退出就 SIGKILL。
func hangup(p *process) {
	if exited(p) {
		return
	}
	pid := p.cmd.Process.Pid
	syscall.Kill(-pid, syscall.SIGHUP)
	go func() {
		select {
		case <-p.exited:
		case <-time.After(2 * time.Second):
			syscall.Kill(-pid, syscall.SIGKILL)
		}
	}()
}

func exited(p *process) bool {
	select {
	case <-p.exited:
		return true
	default:
		return false
	}
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		if ws, ok := ee.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			return 128 + int(ws.Signal())
		}
		return ee.ExitCode()
	}
	return 1
}
