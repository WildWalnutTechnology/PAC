package update

// 自动更新（docs/proposals/remote-control-v2.md 4.2）：`pac-node run` 每次和账户同步时拿到
// node: {latest, minimum, rolloutPercent}，这里决定要不要换、什么时候换。真正的下载、验签、
// 只装更新的版本、自检和回滚仍然走 Apply 那条路，自动更新不引入新的信任对象：控制面只能让节点
// 「去查」，装什么由发布密钥的签名决定。
//
// 状态在节点目录的 auto-update.json 里（AutoFile），只有节点写；开关单独在 auto-update-switch.json 里
// （SwitchFile），只有 pac-node update --auto 写。两边各写各的文件，节点保存状态时不会把刚关掉的开关盖回去。

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// AutoFile 是节点目录里自动更新的状态文件；SwitchFile 是开关。
const (
	AutoFile   = "auto-update.json"
	SwitchFile = "auto-update-switch.json"
)

const (
	// IdleBefore 是没有会话满多久才换（版本低于最低版本时不等）。
	IdleBefore = 5 * time.Minute
	// MaxJitter 是轮到之后再随机等多久的上限，免得同一批设备同时重启。
	MaxJitter = 30 * time.Minute
	// BlockAfterRollback 是回滚之后同一个版本多久不再自动尝试。
	BlockAfterRollback = 24 * time.Hour
	// 失败后的退避：第一次 15 分钟，之后每次翻倍，最多 6 小时。
	backoffFirst = 15 * time.Minute
	backoffMax   = 6 * time.Hour
)

// Offer 是账户同步应答里的 node。
type Offer struct {
	Latest         string `json:"latest"`
	Minimum        string `json:"minimum"`
	RolloutPercent int    `json:"rolloutPercent"`
}

// AutoState 是 auto-update.json。
type AutoState struct {
	// Off 是用户关掉了自动更新（pac-node update --auto off）。默认开。取自 SwitchFile，不写进 AutoFile。
	Off bool `json:"-"`
	// Paused 不为空时这个进程不自动更新（说明原因，例如服务跑的不是安装目录里的那一份程序）。
	Paused string `json:"paused,omitempty"`
	// Offer 是最近一次从账户拿到的，At 是什么时候。
	Offer   *Offer    `json:"offer,omitempty"`
	OfferAt time.Time `json:"offerAt,omitempty"`
	// Plan 是排好的下一次更新。
	Plan *AutoPlan `json:"plan,omitempty"`
	// Last 是上一次自动尝试的结果。
	Last *AutoAttempt `json:"last,omitempty"`
	// Blocked 是回滚过的版本，到这个时间之前不再自动尝试。
	Blocked map[string]time.Time `json:"blocked,omitempty"`
	// SeenRollback 是已经记过的那次回滚（update.json 的 At），免得同一次回滚每次启动都重新计 24 小时。
	SeenRollback time.Time `json:"seenRollback,omitempty"`
}

// AutoPlan 是排好的一次更新。
type AutoPlan struct {
	Version string `json:"version"`
	// Urgent：现在的版本低于最低版本，不等空闲、不加随机延迟。
	Urgent bool `json:"urgent,omitempty"`
	// NotBefore 是随机延迟之后最早什么时候换；之后还要等空闲满 IdleBefore。
	NotBefore time.Time `json:"notBefore"`
	// Failures 是这个版本连续失败了几次，RetryAt 之前不再试。
	Failures int       `json:"failures,omitempty"`
	RetryAt  time.Time `json:"retryAt,omitempty"`
}

// AutoAttempt 是一次自动尝试。
type AutoAttempt struct {
	Version string    `json:"version"`
	At      time.Time `json:"at"`
	OK      bool      `json:"ok"`
	Code    string    `json:"code,omitempty"`
	Error   string    `json:"error,omitempty"`
}

// Enabled 说明自动更新开着。
func (s *AutoState) Enabled() bool { return !s.Off }

// ReadAuto 读节点目录里的状态和开关；没有或读不了时是默认（开）。
func ReadAuto(dir string) *AutoState {
	var s AutoState
	if b, err := os.ReadFile(filepath.Join(dir, AutoFile)); err == nil {
		if json.Unmarshal(b, &s) != nil {
			s = AutoState{}
		}
	}
	s.Off = !SwitchOn(dir)
	return &s
}

// SwitchOn 读开关：没有文件、或者文件读不了，都是开（默认开，D3）。
func SwitchOn(dir string) bool {
	var sw struct {
		Enabled *bool `json:"enabled"`
	}
	b, err := os.ReadFile(filepath.Join(dir, SwitchFile))
	if err != nil || json.Unmarshal(b, &sw) != nil || sw.Enabled == nil {
		return true
	}
	return *sw.Enabled
}

// SetSwitch 写开关（只有 pac-node update --auto 调用）。
func SetSwitch(dir string, on bool) error {
	b, _ := json.Marshal(map[string]bool{"enabled": on})
	return writeAtomic(filepath.Join(dir, SwitchFile), append(b, '\n'))
}

// WriteAuto 写回状态（只有节点调用；开关不在里面）。
func WriteAuto(dir string, s *AutoState) error {
	b, _ := json.MarshalIndent(s, "", "  ")
	return writeAtomic(filepath.Join(dir, AutoFile), append(b, '\n'))
}

func writeAtomic(path string, b []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// RolloutBucket 是这台设备在灰度里的位置（0–99），只由设备 ID 决定：同一台设备每次发布都在同一批，
// 先拿到新版本的总是那 10%。
func RolloutBucket(deviceID string) int {
	sum := sha256.Sum256([]byte("pac-node-rollout:v1\n" + deviceID))
	return int(binary.BigEndian.Uint64(sum[:8]) % 100)
}

// InRollout 说明这台设备在 percent% 那一批里。设备 ID 为空时不在任何一批（100% 除外）。
func InRollout(deviceID string, percent int) bool {
	switch {
	case percent >= 100:
		return true
	case percent <= 0 || deviceID == "":
		return false
	}
	return RolloutBucket(deviceID) < percent
}

// 不更新的原因（AutoDecision.Reason）。
const (
	ReasonOff          = "off"
	ReasonPaused       = "paused"
	ReasonNoOffer      = "no_offer"
	ReasonCurrent      = "current"
	ReasonNotInRollout = "not_in_rollout"
	ReasonRolledBack   = "rolled_back"
	ReasonPending      = "pending"
	ReasonUpdate       = "update"
)

// AutoDecision 是对一次 Offer 的判断。
type AutoDecision struct {
	Version string
	Urgent  bool
	Reason  string
	// BlockedUntil 在 Reason 是 rolled_back 时有值。
	BlockedUntil time.Time
}

// Decide 判断要不要换到 offer.Latest。marker 是 update.json（可以为 nil）。
func Decide(s *AutoState, o *Offer, current, deviceID string, marker *Marker, now time.Time) AutoDecision {
	switch {
	case s.Off:
		return AutoDecision{Reason: ReasonOff}
	case s.Paused != "":
		return AutoDecision{Reason: ReasonPaused}
	case o == nil || versionRe.FindStringSubmatch(strings.TrimSpace(o.Latest)) == nil:
		return AutoDecision{Reason: ReasonNoOffer}
	case marker != nil && marker.State == StatePending:
		// 刚换上的版本还没站住：先等它确认或回滚。
		return AutoDecision{Reason: ReasonPending}
	}
	latest := strings.TrimSpace(o.Latest)
	// 只往前走：同一个或更旧的版本不换（Apply 也会拒绝，这里先不去下载）。
	if Compare(latest, current) <= 0 {
		return AutoDecision{Reason: ReasonCurrent}
	}
	min := strings.TrimSpace(o.Minimum)
	urgent := min != "" && versionRe.FindStringSubmatch(min) != nil && Compare(current, min) < 0
	if until, ok := s.Blocked[latest]; ok && now.Before(until) {
		return AutoDecision{Version: latest, Reason: ReasonRolledBack, BlockedUntil: until}
	}
	if !urgent && !InRollout(deviceID, o.RolloutPercent) {
		return AutoDecision{Version: latest, Reason: ReasonNotInRollout}
	}
	return AutoDecision{Version: latest, Urgent: urgent, Reason: ReasonUpdate}
}

// NoteRollback 把 update.json 里的回滚记进 Blocked：这个版本 24 小时内不再自动尝试。
// 回 true 表示状态变了。每次回滚只记一次（按 update.json 的 At 认）。
func (s *AutoState) NoteRollback(marker *Marker, now time.Time) bool {
	changed := false
	for v, until := range s.Blocked {
		if !now.Before(until) {
			delete(s.Blocked, v)
			changed = true
		}
	}
	if marker == nil || marker.State != StateRolledBack || marker.Version == "" || marker.At.Equal(s.SeenRollback) {
		return changed
	}
	if s.Blocked == nil {
		s.Blocked = map[string]time.Time{}
	}
	s.Blocked[marker.Version] = now.Add(BlockAfterRollback)
	s.SeenRollback = marker.At
	if s.Plan != nil && s.Plan.Version == marker.Version {
		s.Plan = nil
	}
	return true
}

// Schedule 按判断排计划：换了目标版本就重新抽随机延迟；不该更新时清掉计划。回 true 表示状态变了。
func (s *AutoState) Schedule(d AutoDecision, now time.Time, jitter func(time.Duration) time.Duration) bool {
	if d.Reason != ReasonUpdate {
		if s.Plan == nil {
			return false
		}
		s.Plan = nil
		return true
	}
	if s.Plan != nil && s.Plan.Version == d.Version {
		if d.Urgent && (!s.Plan.Urgent || s.Plan.NotBefore.After(now)) {
			// 变成了必须更新：不再等随机延迟。
			s.Plan.Urgent, s.Plan.NotBefore = true, now
			return true
		}
		if !d.Urgent && s.Plan.Urgent {
			s.Plan.Urgent = false
			return true
		}
		return false
	}
	if jitter == nil {
		jitter = RandomJitter
	}
	p := &AutoPlan{Version: d.Version, Urgent: d.Urgent, NotBefore: now}
	if !d.Urgent {
		p.NotBefore = now.Add(jitter(MaxJitter))
	}
	s.Plan = p
	return true
}

// RandomJitter 是 [0, max] 里的随机时长。
func RandomJitter(max time.Duration) time.Duration {
	if max <= 0 {
		return 0
	}
	return time.Duration(rand.Int64N(int64(max) + 1))
}

// Due 说明计划到点了：过了随机延迟和退避，并且空闲够久（必须更新时不看空闲）。
// idleFor 是到现在已经连续空闲了多久。
func (s *AutoState) Due(now time.Time, idleFor time.Duration) bool {
	p := s.Plan
	if s.Off || p == nil || now.Before(p.NotBefore) || (!p.RetryAt.IsZero() && now.Before(p.RetryAt)) {
		return false
	}
	return p.Urgent || idleFor >= IdleBefore
}

// Failed 记一次失败，按次数退避。签名不对、版本更旧这种不会自己变好的，直接退到最长。
func (s *AutoState) Failed(version, code, msg string, now time.Time) {
	s.Last = &AutoAttempt{Version: version, At: now.UTC(), Code: code, Error: msg}
	if s.Plan == nil || s.Plan.Version != version {
		return
	}
	s.Plan.Failures++
	wait := backoffFirst
	for i := 1; i < s.Plan.Failures && wait < backoffMax; i++ {
		wait *= 2
	}
	switch code {
	case "bad_signature", "bad_manifest", "older", "no_build", "self_check", "checksum", "too_large":
		wait = backoffMax
	}
	if wait > backoffMax {
		wait = backoffMax
	}
	s.Plan.RetryAt = now.Add(wait)
}

// Succeeded 记一次成功：新程序已经换上，节点马上重启。
func (s *AutoState) Succeeded(version string, now time.Time) {
	s.Last = &AutoAttempt{Version: version, At: now.UTC(), OK: true}
	s.Plan = nil
}

// Next 是下一次可能更新的时间（给 --status 看）：计划的随机延迟和退避里晚的那个；没有计划时为零。
func (s *AutoState) Next() time.Time {
	if s.Plan == nil {
		return time.Time{}
	}
	next := s.Plan.NotBefore
	if s.Plan.RetryAt.After(next) {
		next = s.Plan.RetryAt
	}
	return next
}

// Idle 记会话从什么时候起没有了。
type Idle struct {
	since time.Time
	busy  bool
}

// NewIdle 从 start 起算空闲：节点刚启动时也要等满 IdleBefore。
func NewIdle(start time.Time) *Idle { return &Idle{since: start} }

// Observe 记一次观察：busy 为真表示现在有会话。
func (i *Idle) Observe(busy bool, now time.Time) {
	if busy {
		i.busy = true
		i.since = now
		return
	}
	if i.busy {
		i.busy = false
		i.since = now
	}
}

// For 是到 now 已经连续空闲了多久；现在有会话时为 0。
func (i *Idle) For(now time.Time) time.Duration {
	if i.busy || now.Before(i.since) {
		return 0
	}
	return now.Sub(i.since)
}
