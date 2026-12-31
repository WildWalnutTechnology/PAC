package remotescreen

import (
	"bytes"
	"encoding/json"
	"time"
	"unicode/utf8"
)

// Called with mu held. An ordinary SSH screen command, a relay, a viewer or a
// window share cannot acquire this capability, even by sending its messages.
func (s *session2) unlockAllowed() bool {
	return s.sys.Unlock != nil && s.opts.Direct && s.opts.Window == 0 && s.active &&
		s.canControl && !s.downgraded && !s.stopped && s.ctx.Err() == nil
}

// Piggyback on the existing heartbeat. Only the system's state, never an
// accepted submission, confirms that the desktop is available again.
func (s *session2) reportDesktop(reply map[string]any) {
	if s.unlockAllowed() {
		state := s.sys.Unlock.State()
		reply["desktopLocked"] = state == "locked"
		reply["desktopState"] = state
		if reply["type"] == "ready" && state != "unavailable" && s.sys.Unlock.Binding != "" {
			reply["unlockBinding"] = s.sys.Unlock.Binding
		}
		if state != "locked" {
			s.unlockUntil = time.Time{}
		}
		// Sleep, switching users and lost permission must not re-arm a submission.
		if state == "unlocked" {
			s.unlockUsed = false
		}
	}
}

// The sole control reader serializes this exchange with input and settings.
// No password is retained in session state or forwarded to the input queue,
// clipboard, activity log, or an alternate input transport.
func (s *session2) handleUnlock(kind string, payload []byte) {
	defer clear(payload)
	s.mu.Lock()
	until := s.unlockUntil
	s.unlockUntil = time.Time{}
	if kind == "unlock_cancel" || !s.unlockAllowed() {
		s.mu.Unlock()
		return
	}
	available := !s.unlockUsed && s.sys.Unlock.State() == "locked"
	if kind == "unlock_submit" {
		available = available && time.Now().Before(until)
		// Consume even on invalid input, changed focus or failure. Never retry.
		s.unlockUsed = true
	}
	s.mu.Unlock()

	state := "unavailable"
	if available && kind == "unlock_prepare" && s.sys.Unlock.Prepare() {
		state = "ready"
	}
	if available && kind == "unlock_submit" && len(payload) <= 4096 {
		var entry struct {
			Password []byte `json:"password"`
		}
		err := json.Unmarshal(payload, &entry)
		defer clear(entry.Password)
		if err == nil && len(entry.Password) > 0 && len(entry.Password) <= 1024 &&
			utf8.Valid(entry.Password) && !bytes.ContainsAny(entry.Password, "\x00\r\n") &&
			s.ctx.Err() == nil && s.sys.Unlock.Submit(entry.Password) {
			state = "submitted"
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.unlockAllowed() {
		return
	}
	if state == "ready" {
		if s.sys.Unlock.State() == "locked" {
			s.unlockUntil = time.Now().Add(90 * time.Second)
		} else {
			state = "unavailable"
		}
	}
	s.send(map[string]any{"type": "unlock_state", "state": state})
}
