package screen

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
)

// Windows loopback includes sound from this process. Do not play a remote
// microphone into the same output we are sharing back with the controller.
type soundMode uint8

const (
	soundOff soundMode = iota
	soundSystem
	soundMicrophone
)

type soundOptions struct{ system, microphone bool }

func toggleSound(selected, choice soundMode) soundMode {
	if selected == choice || (choice != soundSystem && choice != soundMicrophone) {
		return soundOff
	}
	return choice
}

func soundChoices(s ShareSession) soundOptions {
	return soundOptions{
		system:     s.Control && s.AudioPermission != nil && s.Audio != nil,
		microphone: s.Control && s.MicrophonePermission != nil && s.Microphone != nil,
	}
}

func (o soundOptions) permits(mode soundMode) bool {
	return (mode == soundSystem && o.system) || (mode == soundMicrophone && o.microphone)
}

// All operations on an endpoint run on the same worker. The platform pins
// this worker to the COM thread until close, including failure paths.
type soundEndpoint interface {
	start() error
	current() bool
	read() ([]byte, error)
	play(MicrophonePacket, func() bool) error
	close()
}

type attendedSound struct {
	mode       soundMode
	open       func() (soundEndpoint, error)
	allowed    func() error
	permission func(bool)
	send       func(uint64, []byte)
	packets    <-chan MicrophonePacket
	mu         sync.Mutex
	granted    bool
	id         atomic.Uint64
	changed    chan struct{}
	ctx        context.Context
	cancel     context.CancelFunc
	done       chan struct{}
}

func newAttendedSound(ctx context.Context, s ShareSession, mode soundMode, allowed func() error, open func() (soundEndpoint, error)) *attendedSound {
	if !soundChoices(s).permits(mode) || allowed == nil || open == nil || ctx.Err() != nil {
		return nil
	}
	ctx, cancel := context.WithCancel(ctx)
	a := &attendedSound{mode: mode, open: open, allowed: allowed, ctx: ctx, cancel: cancel, changed: make(chan struct{}, 1), done: make(chan struct{})}
	if mode == soundSystem {
		a.permission, a.send = s.AudioPermission, s.Audio
	} else {
		a.permission, a.packets = s.MicrophonePermission, s.Microphone
	}
	return a
}

// Call before Ready, once the host has selected a mode and the stop button
// is visible. The audio engine remains closed until the peer also opts in.
func (a *attendedSound) grant() {
	if a == nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.granted || a.ctx.Err() != nil {
		return
	}
	if a.allowed() != nil {
		a.cancel()
		return
	}
	a.granted = true
	a.permission(true)
	go a.run()
}

func (a *attendedSound) revoke() {
	if a == nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.cancel()
	a.id.Store(0)
	if a.granted {
		a.granted = false
		a.permission(false)
	}
}

func (a *attendedSound) configure(cfg StreamConfig) {
	if a == nil {
		return
	}
	if !cfg.Control {
		a.revoke()
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.granted || a.ctx.Err() != nil {
		return
	}
	next := cfg.AudioID
	if a.mode == soundMicrophone {
		next = cfg.MicrophoneID
	}
	if a.id.Swap(next) != next {
		select {
		case a.changed <- struct{}{}:
		default:
		}
	}
}

func (a *attendedSound) enabled(id uint64) bool {
	return id != 0 && a.id.Load() == id && a.ctx.Err() == nil
}

func (a *attendedSound) active(id uint64) bool {
	// The local authorization check can block on disk. Recheck the epoch
	// afterwards, and never perform file I/O while holding a WASAPI buffer.
	return a.enabled(id) && a.allowed() == nil && a.enabled(id)
}

func (a *attendedSound) run() {
	defer close(a.done)
	defer a.revoke()
	for a.ctx.Err() == nil {
		if id := a.id.Load(); id != 0 {
			if !a.stream(id) {
				return
			}
			continue
		}
		select {
		case <-a.ctx.Done():
			return
		case <-a.changed:
		}
	}
}

// Return true only for a normal mute or a newer enable ID. A missing device,
// lost indicator or driver error revokes this session's local grant.
func (a *attendedSound) stream(id uint64) bool {
	if !a.active(id) {
		return a.id.Load() != id
	}
	endpoint, err := a.open()
	if err != nil || endpoint == nil {
		return false
	}
	defer endpoint.close()
	// Preparing a native audio endpoint can outlast a remote mute, local
	// revocation, or disconnect. Never start an obsolete endpoint.
	if !endpoint.current() {
		return false
	}
	if !a.active(id) {
		return a.id.Load() != id
	}
	if endpoint.start() != nil {
		return false
	}
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	var check time.Time
	for a.enabled(id) {
		select {
		case <-a.ctx.Done():
			return false
		case <-a.changed:
			continue
		case p, ok := <-a.packets:
			if !ok {
				return false
			}
			if p.ID != id || p.PlaybackBudget(time.Now()) == 0 {
				continue
			}
			if !a.active(id) {
				return a.id.Load() != id
			}
			if !endpoint.current() || endpoint.play(p, func() bool { return a.enabled(id) }) != nil {
				return false
			}
		case now := <-ticker.C:
			if !now.Before(check) {
				if !a.active(id) {
					return a.id.Load() != id
				}
				if !endpoint.current() {
					return false
				}
				check = now.Add(200 * time.Millisecond)
			}
			if a.mode != soundSystem {
				continue
			}
			pcm, err := endpoint.read()
			if err != nil || len(pcm) > wire.MaxAudioBytes || len(pcm)%2 != 0 {
				return false
			}
			if len(pcm) == 0 {
				continue
			}
			if !a.active(id) {
				return a.id.Load() != id
			}
			a.send(id, pcm)
		}
	}
	return true
}
