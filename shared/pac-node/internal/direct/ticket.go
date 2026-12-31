package direct

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/netip"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/sshd"
)

// 票据（第 6 节）：base64url(payloadJSON) "." base64url(ed25519 签名)。签的是 payloadJSON 的原始字节，
// 签名密钥是云电脑的设备访问私钥，公钥就是 ssh.json 里这台云电脑登记的那把 ssh-ed25519。
const (
	Audience = "pac-screen-direct"
	// MaxTicketBytes 是票据最长多少字节（正常的不到 1 KiB）。
	MaxTicketBytes = 4096
	// Lifetime 是 ACO 签发的有效期；ClockSkew 是两边时钟能差多少。exp 比现在晚出这两者之和的票据不收：
	// 用过的 nonce 只记到票据过期，有效期没有上限的票据就没法防重放。
	Lifetime  = 60 * time.Second
	ClockSkew = 30 * time.Second
)

// Refusal 是有明确原因的拒绝：Code 写进活动记录和 error 控制帧。
type Refusal struct {
	Code string
	Msg  string
}

func (r *Refusal) Error() string { return r.Code + ": " + r.Msg }

func refuse(code, msg string) error { return &Refusal{Code: code, Msg: msg} }

// Ticket 是票据的内容。
type Ticket struct {
	V             int    `json:"v"`
	Aud           string `json:"aud"`
	Cloud         string `json:"cloud"`
	Target        string `json:"target"`
	ControllerIP  string `json:"controllerIp"`
	Mode          string `json:"mode"`
	ControllerKey string `json:"controllerKey,omitempty"`
	Nonce         string `json:"nonce"`
	Exp           int64  `json:"exp"`

	// Key 是验过签名的那把公钥（ssh.json 里的原文），算指纹用。
	Key ssh.PublicKey `json:"-"`
}

var (
	cloudName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$`)
	targetID  = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)
)

// CloudKeys 是 ssh.json 里名字等于 cloud 的云电脑登记的 Ed25519 公钥（同名的可能不止一条：一条私网、一条隐私网关）。
func CloudKeys(cfg sshd.Config, cloud string) []ssh.PublicKey {
	var out []ssh.PublicKey
	if cloud == "" {
		return nil
	}
	for _, a := range cfg.Authorized {
		if a.Name != cloud || !strings.HasPrefix(a.Tag, "tag:cc-") {
			continue
		}
		k, _, _, _, err := ssh.ParseAuthorizedKey([]byte(a.PublicKey))
		if err != nil || k.Type() != ssh.KeyAlgoED25519 {
			continue
		}
		out = append(out, k)
	}
	return out
}

func ed25519Key(k ssh.PublicKey) ed25519.PublicKey {
	ck, ok := k.(ssh.CryptoPublicKey)
	if !ok {
		return nil
	}
	pub, ok := ck.CryptoPublicKey().(ed25519.PublicKey)
	if !ok || len(pub) != ed25519.PublicKeySize {
		return nil
	}
	return pub
}

// ParseTicket 拆开票据、用 keys(cloud) 给出的公钥验签名，再检查和连接无关的字段。
// 签名对不上之前不看任何别的东西（也不碰 nonce）。
func ParseTicket(raw string, keys func(cloud string) []ssh.PublicKey) (*Ticket, error) {
	if raw == "" || len(raw) > MaxTicketBytes {
		return nil, refuse("bad_ticket", "the ticket cannot be read")
	}
	p64, s64, ok := strings.Cut(raw, ".")
	if !ok || strings.Contains(s64, ".") {
		return nil, refuse("bad_ticket", "the ticket cannot be read")
	}
	payload, perr := base64.RawURLEncoding.Strict().DecodeString(p64)
	sig, serr := base64.RawURLEncoding.Strict().DecodeString(s64)
	if perr != nil || serr != nil || len(sig) != ed25519.SignatureSize {
		return nil, refuse("bad_ticket", "the ticket cannot be read")
	}
	var t Ticket
	if err := json.Unmarshal(payload, &t); err != nil {
		return nil, refuse("bad_ticket", "the ticket cannot be read")
	}
	if !cloudName.MatchString(t.Cloud) {
		return nil, refuse("bad_ticket", "the ticket names no cloud computer")
	}
	candidates := keys(t.Cloud)
	if len(candidates) == 0 {
		return nil, refuse("unknown_cloud", "this device does not let "+t.Cloud+" in")
	}
	for _, k := range candidates {
		if pub := ed25519Key(k); pub != nil && ed25519.Verify(pub, payload, sig) {
			t.Key = k
			break
		}
	}
	if t.Key == nil {
		return nil, refuse("bad_signature", "the ticket is not signed by "+t.Cloud)
	}
	switch {
	case t.V != 1:
		return nil, refuse("bad_ticket", "unknown ticket version")
	case t.Aud != Audience:
		return nil, refuse("wrong_audience", "the ticket is not for a direct screen session")
	case t.Mode != "view" && t.Mode != "control":
		return nil, refuse("bad_ticket", "the ticket has no valid mode")
	case !targetID.MatchString(t.Target):
		return nil, refuse("bad_ticket", "the ticket has no valid target")
	case t.Exp <= 0:
		return nil, refuse("bad_ticket", "the ticket has no expiry")
	}
	if n, err := base64.RawURLEncoding.Strict().DecodeString(t.Nonce); err != nil || len(n) != 32 {
		return nil, refuse("bad_ticket", "the ticket has no valid nonce")
	}
	if ip, err := netip.ParseAddr(t.ControllerIP); err != nil || ip.Zone() != "" {
		return nil, refuse("bad_ticket", "the ticket has no valid controller address")
	}
	if t.ControllerKey != "" {
		// 同 hostControllerKey：P-256 未压缩公钥（65 字节，0x04 开头）的 base64url。
		k, err := base64.RawURLEncoding.Strict().DecodeString(t.ControllerKey)
		if err != nil || len(k) != 65 || k[0] != 4 {
			return nil, refuse("bad_ticket", "the ticket has no valid controller key")
		}
	}
	return &t, nil
}

// Expect 是这条连接上票据必须对上的东西。
type Expect struct {
	Target string
	Peer   netip.Addr
	Now    time.Time
}

// Check 检查票据是否给这台设备、这个对端，而且还在有效期内。
func (t *Ticket) Check(e Expect) error {
	if e.Target == "" || t.Target != e.Target {
		return refuse("wrong_target", "the ticket is for another device")
	}
	want, _ := netip.ParseAddr(t.ControllerIP)
	if !e.Peer.IsValid() || want.Unmap() != e.Peer.Unmap() {
		return refuse("wrong_peer", "the ticket was issued to another address")
	}
	exp := time.Unix(t.Exp, 0)
	if !e.Now.Before(exp) {
		return refuse("expired", "the ticket has expired")
	}
	if exp.Sub(e.Now) > Lifetime+ClockSkew {
		return refuse("bad_ticket", "the ticket is valid for too long")
	}
	return nil
}

// Nonces 记住用过的 nonce，直到它的票据过期。
type Nonces struct {
	mu   sync.Mutex
	seen map[string]time.Time
}

// MaxNonces 是同时记住多少个；满了就拒绝新的，不忘旧的（忘掉就能重放）。
const MaxNonces = 10000

// Use 用掉一个 nonce：第一次见回 nil，见过（或记不下了）回拒绝。
func (n *Nonces) Use(nonce string, exp, now time.Time) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.seen == nil {
		n.seen = map[string]time.Time{}
	}
	for k, until := range n.seen {
		if !now.Before(until) {
			delete(n.seen, k)
		}
	}
	if _, used := n.seen[nonce]; used {
		return refuse("replayed", "the ticket was already used")
	}
	if len(n.seen) >= MaxNonces {
		return refuse("busy", "too many direct connections; try again shortly")
	}
	// 多记一个时钟偏差：对端的时钟慢一点时，同一张票也不能再用。
	n.seen[nonce] = exp.Add(ClockSkew)
	return nil
}
