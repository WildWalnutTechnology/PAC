package direct

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

// A pair of anonymous pipes keeps the grant exchange separate from the
// viewer's stdin/stdout. Neither pipe has a name or a listening address.
type rtcPipes struct{ read, write *os.File }

func (p rtcPipes) Read(b []byte) (int, error)  { return p.read.Read(b) }
func (p rtcPipes) Write(b []byte) (int, error) { return p.write.Write(b) }
func (p rtcPipes) Close() error {
	defer p.write.Close()
	return p.read.Close()
}

func StartScreenCommand(ctx context.Context, cmd *exec.Cmd, issue RTCIssuer, renewable bool) error {
	if issue == nil {
		return cmd.Start()
	}
	var attr syscall.SysProcAttr
	if cmd.SysProcAttr != nil {
		attr = *cmd.SysProcAttr
	}
	if attr.NoInheritHandles || attr.ParentProcess != 0 || len(attr.AdditionalInheritedHandles) != 0 {
		return errRTC
	}
	requests, request, err := os.Pipe()
	if err != nil {
		return errRTC
	}
	defer request.Close()
	reply, replies, err := os.Pipe()
	if err != nil {
		requests.Close()
		return errRTC
	}
	defer reply.Close()
	parent := rtcPipes{requests, replies}
	// Go's process handle list restricts inheritance to this command. Close
	// our copies of both child ends as soon as Start returns, including on error.
	for _, f := range []*os.File{reply, request} {
		h := windows.Handle(f.Fd())
		if windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT) != nil {
			parent.Close()
			return errRTC
		}
		attr.AdditionalInheritedHandles = append(attr.AdditionalInheritedHandles, syscall.Handle(h))
	}
	cmd.SysProcAttr = &attr
	version := 1
	if renewable {
		version = 2
	}
	cmd.Env = append(cmd.Environ(), fmt.Sprintf("%s=%d:%d:%d", EnvRTCPipe, version, reply.Fd(), request.Fd()))
	if err := cmd.Start(); err != nil {
		parent.Close()
		return err
	}
	go serveRTCPipe(ctx, parent, issue, renewable)
	return nil
}

var inheritedRTC io.ReadWriteCloser
var inheritedRenewable bool

func init() {
	// Drop inheritance before any screen probes or SDK children can start.
	raw := os.Getenv(EnvRTCPipe)
	if raw == "" {
		return
	}
	_ = os.Unsetenv(EnvRTCPipe)
	parts := strings.Split(raw, ":")
	if len(parts) != 3 || (parts[0] != "1" && parts[0] != "2") {
		return
	}
	var ends [2]uintptr
	for i, value := range parts[1:] {
		n, err := strconv.ParseUint(value, 10, strconv.IntSize)
		if err != nil || n == 0 || uintptr(n) == os.Stdin.Fd() || uintptr(n) == os.Stdout.Fd() || uintptr(n) == os.Stderr.Fd() {
			return
		}
		h := windows.Handle(n)
		kind, err := windows.GetFileType(h)
		if err != nil || kind != windows.FILE_TYPE_PIPE || windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, 0) != nil {
			return
		}
		ends[i] = uintptr(n)
	}
	if ends[0] == ends[1] {
		return
	}
	inheritedRTC = rtcPipes{os.NewFile(ends[0], "screen-rtc-reply"), os.NewFile(ends[1], "screen-rtc-request")}
	inheritedRenewable = parts[0] == "2"
	_ = os.Setenv(EnvRTCPipe, parts[0])
}

func openRTCPipe() (io.ReadWriteCloser, bool) {
	_ = os.Unsetenv(EnvRTCPipe)
	conn := inheritedRTC
	inheritedRTC = nil
	return conn, inheritedRenewable
}
