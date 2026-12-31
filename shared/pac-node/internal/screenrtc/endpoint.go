// Package screenrtc connects one PAC screen session to a per-user VolcEngine
// RTC helper. The application must negotiate the transport and obtain separate
// short-lived tickets for the two authenticated peers. No signing key is needed
// by either endpoint.
package screenrtc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	remote "github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
)

type Ticket = wire.RTCTicket

func validPair(p, v Ticket) bool {
	return p.Valid() && v.Valid() && p.Role == "publish" && v.Role == "subscribe" &&
		p.Room == v.Room && p.AppID == v.AppID && p.UID == v.Peer && p.Peer == v.UID && p.Token != v.Token &&
		p.Width == v.Width && p.Height == v.Height && p.FPS == v.FPS && p.Kbps == v.Kbps && p.Profile == v.Profile && p.InputOnly == v.InputOnly
}

// Options are local policy, never derived from a viewer message.
type Options struct {
	// FixedRate ignores bandwidth feedback only for controlled A/B tests.
	FixedRate bool
}

// Event carries either a decoded SDK notification or a complete PAC v2 video
// payload (without its length prefix). Only the subscriber receives video.
type Event struct {
	Type    string  `json:"type"`
	Op      string  `json:"op,omitempty"`
	Code    int     `json:"code,omitempty"`
	Enabled bool    `json:"enabled,omitempty"`
	FPS     int     `json:"fps,omitempty"`
	Kbps    int     `json:"kbps,omitempty"`
	Width   int     `json:"width,omitempty"`
	Height  int     `json:"height,omitempty"`
	Loss    float64 `json:"loss,omitempty"`
	RTT     int     `json:"rtt,omitempty"`
	Jitter  int     `json:"jitter,omitempty"`
	Video   []byte  `json:"-"`
	Packet  []byte  `json:"packet,omitempty"`
	InputV1 bool    `json:"inputV1,omitempty"`
}

type Endpoint struct {
	in       io.WriteCloser
	events   chan Event
	feedback chan remote.H264Feedback
	inputs   chan []byte
	done     chan struct{}
	stop     chan struct{}
	once     sync.Once
	publish  bool
	fixed    bool
	writeMu  sync.Mutex
	tokenAck chan struct{}
	cmd      *exec.Cmd
}

// Open starts a trusted local helper. Never derive its path from the peer.
// Drain Events until closed and call Close on both disconnect and revocation.
// Wait for joined and start at the publisher, and subscribed at the viewer,
// before allowing the first keyframe. The ticket travels only over stdin.
func Open(ctx context.Context, helper string, t Ticket, opts Options) (*Endpoint, error) {
	if !filepath.IsAbs(helper) || !t.Valid() {
		return nil, errors.New("invalid RTC endpoint configuration")
	}
	msg, err := json.Marshal(t)
	if err != nil {
		return nil, err
	}
	defer clear(msg)
	cmd := exec.CommandContext(ctx, helper)
	configureHelper(cmd)
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return nil, err
	}
	e := &Endpoint{
		in: in, cmd: cmd, publish: t.Role == "publish", fixed: opts.FixedRate,
		inputs: make(chan []byte, 16),
		events: make(chan Event, 16), feedback: make(chan remote.H264Feedback, 16),
		done: make(chan struct{}), stop: make(chan struct{}),
	}
	if err = remote.WriteFrame(in, remote.FrameControl, msg); err != nil {
		in.Close()
		cmd.Process.Kill()
		cmd.Wait()
		return nil, errors.New("RTC helper startup failed")
	}
	go e.read(ctx, out, t.Width, t.Height)
	return e, nil
}

func (e *Endpoint) Events() <-chan Event { return e.events }

// Transport is for the authorized host only. Requests for a new IDR are
// passed to the PAC encoder in both fixed and adaptive bitrate modes.
func (e *Endpoint) Transport() *remote.H264Transport {
	if !e.publish {
		return nil
	}
	return &remote.H264Transport{Out: e.in, Feedback: e.feedback, InputPackets: e.inputs}
}

func (e *Endpoint) RequestKeyframe() error {
	if e.publish {
		return errors.New("only subscribers may request a keyframe")
	}
	e.writeMu.Lock()
	defer e.writeMu.Unlock()
	return remote.WriteFrame(e.in, remote.FrameControl, []byte(`{"type":"keyframe"}`))
}

func (e *Endpoint) updateToken(ctx context.Context, video *remote.H264Transport, token string) error {
	msg, err := json.Marshal(map[string]string{"type": "update_token", "token": token})
	if err != nil {
		return err
	}
	defer clear(msg)
	ack := make(chan struct{})
	e.writeMu.Lock()
	e.tokenAck = ack
	e.writeMu.Unlock()
	// An unresponsive SDK can also be blocking a previous frame write.
	// Terminating the helper unblocks the pipe in either case.
	stop := context.AfterFunc(ctx, func() { e.cmd.Process.Kill() })
	defer stop()
	if err := video.WritePacket(remote.FrameControl, msg); err != nil {
		return err
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-e.stop:
		return io.ErrClosedPipe
	case <-e.done:
		return io.ErrClosedPipe
	case <-ack:
		return ctx.Err()
	}
}

func (e *Endpoint) read(ctx context.Context, out io.Reader, width, height int) {
	defer close(e.done)
	defer e.cmd.Wait()
	defer e.in.Close()
	defer close(e.events)
	defer close(e.feedback)
	defer close(e.inputs)
	for {
		typ, body, err := remote.ReadFrame(out, remote.FrameControl, remote.FrameVideo)
		if err != nil {
			return
		}
		var ev Event
		switch typ {
		case remote.FrameVideo:
			h, data, err := remote.DecodeVideo(body)
			if e.publish || err != nil || h.Codec != screen.CodecH264 || h.Width != width || h.Height != height || len(data) < 5 || h.CaptureMs <= 0 {
				return
			}
			ev = Event{Type: "video", Video: body}
		case remote.FrameControl:
			if json.Unmarshal(body, &ev) != nil || ev.Type == "" || ev.Type == "video" {
				return
			}
		}
		if ev.Type == "token_updated" {
			e.writeMu.Lock()
			ack := e.tokenAck
			e.tokenAck = nil
			e.writeMu.Unlock()
			if !e.publish || ack == nil {
				return
			}
			close(ack)
			continue
		}
		if ev.Type == "sealed_input" {
			if e.publish && len(ev.Packet) > 28 && len(ev.Packet) <= 512 {
				select {
				case e.inputs <- ev.Packet:
				default: // The ordered original is already on the PAC connection.
				}
			}
			continue
		}
		if e.publish && (ev.Type == "keyframe" || ev.Type == "rate" && ev.Kbps > 0 && !e.fixed) {
			fb := remote.H264Feedback{Keyframe: ev.Type == "keyframe", BitrateKbps: ev.Kbps}
			select {
			case e.feedback <- fb:
			case <-e.stop:
				return
			case <-ctx.Done():
				return
			}
		}
		select {
		case e.events <- ev:
		case <-e.stop:
			return
		case <-ctx.Done():
			return
		}
		if ev.Type == "error" {
			return
		}
	}
}

func (e *Endpoint) Close() error {
	e.once.Do(func() { close(e.stop); e.in.Close() })
	select {
	case <-e.done:
		return nil
	case <-time.After(2 * time.Second):
		e.cmd.Process.Kill()
		<-e.done
		return errors.New("RTC helper shutdown timed out")
	}
}
