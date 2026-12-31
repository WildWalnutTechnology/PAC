//go:build linux

package x11screen

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// Clipboard is the X CLIPBOARD selection as text. Owner changes are counted from XFixes events;
// the text itself goes through xclip, which keeps serving a written selection in the background.
type Clipboard struct{ d *Desktop }

func (d *Desktop) Clipboard() (screen.Clipboard, error) {
	if _, err := exec.LookPath("xclip"); err != nil {
		return nil, err
	}
	return Clipboard{d}, nil
}

func (c Clipboard) command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "xclip", append([]string{"-selection", "clipboard"}, args...)...)
	cmd.Env = append(os.Environ(), "DISPLAY="+c.d.name)
	return cmd
}

func (c Clipboard) ChangeCount() (int64, error) { return c.d.clipboardChanges.Load(), nil }

func (c Clipboard) Read() (screen.ClipboardText, error) {
	count := c.d.clipboardChanges.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := c.command(ctx, "-o", "-t", "UTF8_STRING").Output()
	if err != nil {
		// No owner, or an owner without text: nothing to sync.
		return screen.ClipboardText{Count: count}, nil
	}
	if len(out) > screen.MaxClipboardBytes || !utf8.Valid(out) {
		return screen.ClipboardText{Count: count}, nil
	}
	return screen.ClipboardText{Text: string(out), Count: count}, nil
}

func (c Clipboard) Write(text string) (int64, error) {
	before := c.d.clipboardChanges.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := c.command(ctx, "-i")
	cmd.Stdin = strings.NewReader(text)
	// xclip forks a child that owns the selection and returns once it is set. No stdout or stderr
	// pipes: the child would inherit them and Run would wait for it to exit.
	if err := cmd.Run(); err != nil {
		return before, err
	}
	for deadline := time.Now().Add(300 * time.Millisecond); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if now := c.d.clipboardChanges.Load(); now != before {
			return now, nil
		}
	}
	return c.d.clipboardChanges.Load(), nil
}
