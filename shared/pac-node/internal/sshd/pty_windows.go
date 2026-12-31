package sshd

import (
	"io"
	"os/exec"
	"slices"
	"strings"
	"sync"

	"golang.org/x/sys/windows"
	"tailscale.com/util/winutil"
	"tailscale.com/util/winutil/conpty"
)

var ptySupported = windows.RtlGetVersion().BuildNumber >= 17763

type ptyFile struct {
	io.Reader
	io.Writer
	process windows.Handle
	console *conpty.PseudoConsole
	mu      sync.Mutex
	closed  bool
}

func consoleSize(cols, rows uint32) windows.Coord {
	if cols == 0 {
		cols = 80
	}
	if rows == 0 {
		rows = 24
	}
	return windows.Coord{X: int16(min(cols, 1000)), Y: int16(min(rows, 1000))}
}

func (p *ptyFile) Resize(cols, rows uint32) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.closed {
		p.console.Resize(consoleSize(cols, rows))
	}
}

func (p *ptyFile) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil
	}
	p.closed = true
	// Before Windows 11 24H2, closing with an undrained output pipe can
	// deadlock. Closing the pipe first also unblocks the reader on hangup.
	p.console.OutputPipe().Close()
	return p.console.Close()
}

func (p *ptyFile) wait(_ *exec.Cmd) int {
	defer windows.CloseHandle(p.process)
	if result, err := windows.WaitForSingleObject(p.process, windows.INFINITE); err != nil || result != windows.WAIT_OBJECT_0 {
		return 1
	}
	var code uint32
	if windows.GetExitCodeProcess(p.process, &code) != nil {
		return 1
	}
	return int(code)
}

func startPTY(cmd *exec.Cmd, cols, rows uint32) (*ptyFile, error) {
	if cmd.Err != nil {
		return nil, cmd.Err
	}
	path, err := windows.UTF16PtrFromString(cmd.Path)
	if err != nil {
		return nil, err
	}
	line, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(cmd.Args))
	if err != nil {
		return nil, err
	}
	dir, err := windows.UTF16PtrFromString(cmd.Dir)
	if err != nil {
		return nil, err
	}
	// Environ preserves last-value-wins for protected SSH session variables.
	env := cmd.Environ()
	slices.SortFunc(env, func(a, b string) int {
		k1, _, _ := strings.Cut(a, "=")
		k2, _, _ := strings.Cut(b, "=")
		return strings.Compare(strings.ToUpper(k1), strings.ToUpper(k2))
	})
	console, err := conpty.NewPseudoConsole(consoleSize(cols, rows))
	if err != nil {
		return nil, err
	}
	p := &ptyFile{Reader: console.OutputPipe(), Writer: console.InputPipe(), console: console}
	var startup winutil.StartupInfoBuilder
	defer startup.Close()
	if err := console.ConfigureStartupInfo(&startup); err != nil {
		p.Close()
		return nil, err
	}
	info, inherit, flags, err := startup.Resolve()
	if err != nil {
		p.Close()
		return nil, err
	}
	var pi windows.ProcessInformation
	if err := windows.CreateProcess(path, line, nil, nil, inherit, flags, winutil.NewEnvBlock(env), dir, info, &pi); err != nil {
		p.Close()
		return nil, err
	}
	windows.CloseHandle(pi.Thread)
	p.process = pi.Process
	return p, nil
}
