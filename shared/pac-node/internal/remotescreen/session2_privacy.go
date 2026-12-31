package remotescreen

import (
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// 控制端 Esc 的影响范围：本机按住 Esc 会停止带隐私屏的共享，控制端按的不算。
// 控制端一直按着也只算一秒，不能让本机的 Esc 失效。
const (
	remoteEscapeHeld  = time.Second
	remoteEscapeAfter = 250 * time.Millisecond
	macEscape         = 53
)

// 在 session2.mu 下读写。
type privacyState struct {
	allowed bool // 本机允许这个控制端远程开关隐私屏
	wanted  bool
	on      bool
	failed  bool // 已报告没开成，随后平台确认「已关」时不再重复
}

// onPrivacyPermission：授权只能在远程输入生效之前给出，之后只能撤销。
func (s *session2) onPrivacyPermission(allowed bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped || s.privacy.allowed == allowed || (allowed && (s.active || s.downgraded || !s.opts.Control)) {
		return
	}
	s.privacy.allowed = allowed
	if !allowed && s.active {
		s.privacy.wanted, s.privacy.on = false, false
		s.sendPrivacy("")
		s.push(s.nextConfig())
	}
}

func (s *session2) onPrivacyState(on bool, reason string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped || !s.active || !s.privacy.allowed {
		return
	}
	if on != s.privacy.on {
		if on {
			s.sys.Record("privacy screen on")
		} else {
			s.sys.Record("privacy screen off")
		}
	}
	if !on && reason == "" && s.privacy.failed {
		s.privacy.failed = false
		return
	}
	s.privacy.on = on
	if !on && s.privacy.wanted {
		// 没开成：下次再要求时才算一次新的改动。
		s.privacy.wanted, s.privacy.failed = false, true
		s.push(s.nextConfig())
	}
	s.sendPrivacy(reason)
}

func (s *session2) sendPrivacy(reason string) {
	msg := map[string]any{"type": "privacy_state", "available": s.privacy.allowed, "enabled": s.privacy.on}
	if reason != "" {
		msg["reason"] = reason
	}
	s.send(msg)
}

func (s *session2) noteEscape(e screen.Event) {
	if e.Code != macEscape || (e.Kind != "key_down" && e.Kind != "key_up") {
		return
	}
	limit := remoteEscapeAfter
	if e.Kind == "key_down" {
		limit = remoteEscapeHeld
	}
	s.escapeUntil.Store(time.Now().Add(limit).UnixNano())
}

func (s *session2) remoteEscape() bool { return time.Now().UnixNano() < s.escapeUntil.Load() }
