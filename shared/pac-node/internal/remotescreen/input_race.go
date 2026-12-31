package remotescreen

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"

	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
)

const (
	inputDomain    = wire.InputDomain
	maxInputPacket = wire.MaxInputPacket
	// Stop accepting speculative copies if the authenticated control
	// connection falls behind. Only its reader refreshes peer liveness.
	maxInputLead = 256
)

// Protected by session2.mu, including the actual OS post. PAC always carries
// every event, in order. RTC can only deliver the next missing event early.
type inputRace struct {
	offered, enabled  bool
	applied, reliable uint64
}

// A fresh key is delivered only to the native viewer, in the same authenticated
// handoff as the subscriber grant, after local consent to control. Neither
// native RTC process nor the renderer gets this key.
func (s *session2) offerInput(offer map[string]any, packets <-chan []byte) {
	key := make([]byte, 32)
	rand.Read(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return
	}
	box, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return
	}
	s.inputRace.offered = true
	offer["inputKey"] = key
	go s.roomInputs(box, packets)
}

func (s *session2) roomInputs(box cipher.AEAD, packets <-chan []byte) {
	for {
		select {
		case <-s.ctx.Done():
			return
		case packet, ok := <-packets:
			if !ok {
				// Leave reliable sequencing intact. Tell the native sender to
				// stop copies, even if the SDK has not noticed the peer exit.
				s.mu.Lock()
				if s.inputRoom != nil && s.active && s.ctx.Err() == nil {
					s.send(map[string]any{"type": "external_input_closed"})
				}
				s.mu.Unlock()
				return
			}
			if len(packet) < box.Overhead() || len(packet) > maxInputPacket {
				continue
			}
			cleartext, err := box.Open(nil, nil, packet, []byte(inputDomain))
			if err != nil {
				continue
			}
			var batch []json.RawMessage
			if json.Unmarshal(cleartext, &batch) != nil || len(batch) > 16 {
				continue
			}
			for _, raw := range batch {
				// Never dispatch a room message through the general command
				// handler. Clipboard, grants, settings and stop are PAC-only.
				if err := s.handleInput(raw, true); err != nil {
					s.cancel(err)
					return
				}
			}
		}
	}
}

func (s *session2) handleInput(payload []byte, room bool) error {
	var in struct {
		message
		Display  *float64 `json:"display"`
		InputSeq uint64   `json:"inputSeq"`
	}
	if json.Unmarshal(payload, &in) != nil || in.Type != "input" {
		if room {
			return nil
		}
		return errInvalidMessage
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.active || !s.canControl || s.stopped || s.ctx.Err() != nil {
		return nil
	}

	r := &s.inputRace
	if room && !r.enabled {
		return nil
	}
	if r.enabled {
		n := in.InputSeq
		if room {
			// Ignore replays and gaps. The ordered PAC copy will fill the
			// gap, including a missing mouse-up or modifier release.
			if n != r.applied+1 || n-r.reliable > maxInputLead {
				return nil
			}
			// The final speculative event can itself be a press. Its
			// release could be blocked until teardown if PAC never catches
			// up. Release under the same lock after applying this event.
			if n-r.reliable == maxInputLead {
				defer s.input.reset()
			}
		} else {
			if n == 0 {
				return errInvalidMessage
			}
			r.reliable = max(r.reliable, n)
			if n <= r.applied {
				return nil
			}
		}
		r.applied = n
	}

	// 控制端标明的是已绘制的屏幕，不能用它来切换设备端的输入目标。
	// 新屏首帧写完前抢到的输入或旧屏迟到的输入都不能落在另一块屏上。
	// 单窗口共享只有一个窗口目标，跨屏移动时由 windowLoop 实时更新映射。
	if s.opts.Window == 0 && in.Display != nil && in.Kind != "reset" && *in.Display != float64(s.input.display.Index) {
		return nil
	}
	// 窗口读不到时，它后面可能是别的窗口：只放行松开，不再点击、输入或移动。
	if s.windowGone && in.Kind != "reset" && in.Kind != "up" && in.Kind != "keyup" {
		return nil
	}
	if in.Precise && !s.sys.PreciseScroll {
		return errors.New("this device scrolls by whole lines")
	}
	if s.opts.Window != 0 && in.Kind == "down" {
		s.raiseWindow()
	}
	return s.input.apply(in.message)
}
