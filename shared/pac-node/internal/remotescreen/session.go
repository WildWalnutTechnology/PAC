// Package remotescreen carries an attended main-display session over an already
// authenticated PAC device SSH command. All operating-system input is gated here.
package remotescreen

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

type System struct {
	Share   func(context.Context, string, bool, func(bool), func([]byte), func()) error
	Display func() (screen.Display, error)
	Post    func(screen.Event) error
	OnReady func(mode string)
}

type output struct {
	Type    string `json:"type"`
	Mode    string `json:"mode,omitempty"`
	Data    []byte `json:"data,omitempty"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

func errorCode(err error) string {
	var se *screen.Error
	if errors.As(err, &se) {
		return se.Code
	}
	return ""
}

func WriteError(out io.Writer, err error) {
	_ = json.NewEncoder(out).Encode(output{Type: "error", Code: errorCode(err), Message: err.Error()})
}

const peerTimeout = 45 * time.Second

func Run(parent context.Context, stdin io.Reader, stdout io.Writer, peer string, control bool, system System) error {
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	ready := make(chan string, 1)
	frames := make(chan []byte, 1)
	finished := make(chan error, 1)
	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		if err := writeStream(ctx, stdout, ready, frames, finished); err != nil {
			cancel(err)
		}
	}()

	var mu sync.Mutex
	active, canControl, stopped := false, false, false
	input := inputState{keys: make(map[string]key), post: system.Post}
	stop := func() {
		mu.Lock()
		defer mu.Unlock()
		stopped = true
		active = false
		input.reset()
		cancel(nil)
	}
	defer stop()
	onReady := func(grantedControl bool) {
		mu.Lock()
		defer mu.Unlock()
		if stopped || active || ctx.Err() != nil {
			return
		}
		d, err := system.Display()
		if err == nil && (!d.Main || d.Width < 1 || d.Height < 1) {
			err = errors.New("main display unavailable")
		}
		if err != nil {
			cancel(err)
			return
		}
		input.display = d
		active = true
		canControl = control && grantedControl
		mode := "view"
		if canControl {
			mode = "control"
		}
		if system.OnReady != nil {
			system.OnReady(mode)
		}
		ready <- mode
	}
	onFrame := func(jpeg []byte) {
		mu.Lock()
		defer mu.Unlock()
		if !active || ctx.Err() != nil || len(jpeg) == 0 {
			return
		}
		if len(jpeg) > 2<<20 {
			cancel(errors.New("screen frame exceeds limit"))
			return
		}
		// Replace a frame still waiting for the transport with the most recent one.
		select {
		case <-frames:
		default:
		}
		frames <- jpeg
	}

	lastSeen := time.NewTimer(peerTimeout)
	defer lastSeen.Stop()
	go func() {
		select {
		case <-ctx.Done():
		case <-lastSeen.C:
			cancel(errors.New("controller timed out"))
		}
	}()
	go func() {
		scanner := bufio.NewScanner(stdin)
		scanner.Buffer(make([]byte, 4096), 4096)
		for scanner.Scan() {
			if ctx.Err() != nil {
				return
			}
			var m message
			if json.Unmarshal(scanner.Bytes(), &m) != nil {
				cancel(errors.New("invalid screen message"))
				return
			}
			lastSeen.Reset(peerTimeout)
			switch m.Type {
			case "ping":
				continue
			case "stop":
				cancel(nil)
				return
			case "input":
				if m.Precise {
					cancel(errors.New("protocol 1 scrolls by whole lines"))
					return
				}
				mu.Lock()
				var err error
				if active && canControl && ctx.Err() == nil {
					err = input.apply(m)
				}
				mu.Unlock()
				if err != nil {
					cancel(err)
					return
				}
			default:
				cancel(errors.New("unknown screen message"))
				return
			}
		}
		cancel(scanner.Err())
	}()
	err := system.Share(ctx, peer, control, onReady, onFrame, stop)
	stop()
	if cause := context.Cause(ctx); cause != nil && !errors.Is(cause, context.Canceled) {
		err = cause
	}
	if errors.Is(err, context.Canceled) {
		err = nil
	}
	finished <- err
	// A dead peer may never drain stdout. Revocation and process exit must not
	// depend on it reading the last frame or an error.
	select {
	case <-writerDone:
	case <-time.After(500 * time.Millisecond):
	}
	return err
}

func writeStream(ctx context.Context, stdout io.Writer, ready <-chan string, frames <-chan []byte, finished <-chan error) error {
	enc := json.NewEncoder(stdout)
	var sendFrames <-chan []byte
	for {
		select {
		case err := <-finished:
			if err != nil {
				return enc.Encode(output{Type: "error", Code: errorCode(err), Message: err.Error()})
			}
			return nil
		case mode := <-ready:
			if ctx.Err() == nil {
				if err := enc.Encode(output{Type: "ready", Mode: mode}); err != nil {
					return err
				}
				sendFrames = frames
			}
		case frame := <-sendFrames:
			if ctx.Err() == nil {
				if err := enc.Encode(output{Type: "frame", Data: frame}); err != nil {
					return err
				}
			}
		}
	}
}
