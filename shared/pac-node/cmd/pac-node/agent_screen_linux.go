//go:build linux

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"strings"
	"syscall"

	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/x11screen"
)

// cmdAgentScreen streams the cloud computer's own Agent 电脑 (an X display) over screen protocol 2
// on stdin/stdout. ACO starts it locally for a viewer it has already authenticated; there is no
// local consent because the desktop belongs to the cloud computer, not to a person at it.
//
// It runs only on a cloud computer: the ACO image's root-owned /etc/pac/runtime.env must exist
// (Linux devices keep their state in /etc/pac-node and ~/.pac), so a cloud computer controlling a
// Linux device over SSH cannot use it there to skip that device's screen-sharing consent. It also
// refuses a pac-node SSH session outright.
func cmdAgentScreen(ctx context.Context, args []string) int {
	fail := func(err error) int {
		remotescreen.WriteError2(os.Stdout, err)
		return 1
	}
	if os.Getenv(sshd.EnvPeer) != "" || os.Getenv(sshd.EnvSession) != "" || !cloudComputer(cloudMarker) {
		return fail(errors.New("agent-screen only runs for the cloud computer's own Agent 电脑"))
	}
	fs := flag.NewFlagSet("agent-screen", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	displayName := fs.String("display", os.Getenv("DISPLAY"), "X display of the Agent 电脑, such as :1")
	mode := fs.String("mode", "control", "control or view")
	quality := fs.String("quality", "auto", "auto, smooth, balanced, high or original")
	codec := fs.String("codec", "", "h264 or jpeg; the default is h264 when libx264 is installed")
	viewport := fs.String("viewport", "", "initial viewer area in device pixels (WxH)")
	probe := fs.Bool("probe", false, "print what this pac-node can stream as JSON and exit")
	if err := fs.Parse(args); err != nil {
		return fail(err)
	}
	codecs := []screen.VideoCodec{screen.CodecJPEG}
	if x11screen.Available() == nil {
		codecs = []screen.VideoCodec{screen.CodecH264, screen.CodecJPEG}
	}
	if *probe {
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"ok": true, "protocol": 2, "codecs": screen.CodecNames(codecs), "initialViewport": true})
		return 0
	}
	if fs.NArg() != 0 || (*mode != "view" && *mode != "control") || !strings.HasPrefix(*displayName, ":") {
		return fail(errors.New("usage: pac-node agent-screen --display :N [--mode control|view] [--quality Q] [--codec C] [--viewport WxH]"))
	}
	q, ok := screen.ParseQuality(*quality)
	if !ok {
		return fail(errors.New("quality must be auto, smooth, balanced, high or original"))
	}
	var initial screen.Viewport
	if *viewport != "" {
		initial, ok = screen.ParseViewport(*viewport)
		if !ok {
			return fail(errors.New("viewport must be WxH in device pixels"))
		}
	}
	c := codecs[0]
	if *codec != "" {
		parsed, ok := screen.ParseCodec(*codec)
		if !ok || !containsCodec(codecs, parsed) {
			return fail(errors.New("codec must be one of " + joinCodecs(codecs)))
		}
		c = parsed
	}
	desktop, err := x11screen.Open(*displayName)
	if err != nil {
		return fail(err)
	}
	defer desktop.Close()
	clipboard, _ := desktop.Clipboard()
	sys := remotescreen.System2{
		Share: desktop.Share, Displays: desktop.Displays, Post: desktop.Post,
		Cursor: desktop.Cursor(), Codecs: codecs,
	}
	if clipboard != nil {
		sys.Clipboard = clipboard
	}
	opts := remotescreen.Options{Peer: "Agent 电脑", Control: *mode == "control", Display: 1, Quality: q, Codec: c, Viewport: initial}
	if err := remotescreen.Run2(ctx, bufio.NewReaderSize(os.Stdin, 4096), os.Stdout, opts, sys); err != nil {
		return 1
	}
	return 0
}

// cloudMarker is written by the ACO image (aco/image/bootstrap.sh) and owned by root.
const cloudMarker = "/etc/pac/runtime.env"

// cloudComputer reports whether path is a root-owned file nobody else can write: only root can
// make this machine look like a cloud computer.
func cloudComputer(path string) bool {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o022 != 0 {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && st.Uid == 0
}
