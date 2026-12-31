package grants

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Op 是一次授权修改（2.8「在别的设备上改」）。云电脑在 GrantsRequest 里发一组 Op，
// 本机 CLI、菜单栏也用同样的写法。
//
//	{"op":"allow","cap":"camera"}        勾上一项能力（放宽，要本机确认）
//	{"op":"deny","cap":"camera"}         取消勾选（收窄，立即生效）
//	{"op":"pause","value":true}          暂停借出（收窄）；value=false 恢复借出（放宽）
//	{"op":"note","text":"..."}           分工说明
//	{"op":"routing","preference":"normal","only_when_idle":true,"accepts":["gpu"]}
//	{"op":"add-port","port":11434} / {"op":"remove-port","port":11434}
type Op struct {
	Op           string    `json:"op"`
	Cap          string    `json:"cap,omitempty"`
	Value        *bool     `json:"value,omitempty"`
	Text         string    `json:"text,omitempty"`
	Port         int       `json:"port,omitempty"`
	Preference   string    `json:"preference,omitempty"`
	OnlyWhenIdle *bool     `json:"only_when_idle,omitempty"`
	Accepts      *[]string `json:"accepts,omitempty"`
}

// Apply 把一个 Op 应用到 g 上。
func (op Op) Apply(g *Grants) error {
	switch op.Op {
	case "allow", "deny":
		if op.Cap == "" {
			return errors.New("cap is required")
		}
		return SetAllow(g, op.Cap, op.Op == "allow")
	case "pause":
		g.Paused = op.Value == nil || *op.Value
		return nil
	case "resume":
		g.Paused = false
		return nil
	case "note":
		g.RoleNote = strings.TrimSpace(op.Text)
		return nil
	case "routing":
		if g.Routing == nil {
			g.Routing = &Routing{}
		}
		if op.Preference != "" {
			switch op.Preference {
			case "prefer", "normal", "rarely", "manual":
			default:
				return fmt.Errorf("preference must be prefer, normal, rarely or manual")
			}
			g.Routing.Preference = op.Preference
		}
		if op.OnlyWhenIdle != nil {
			g.Routing.OnlyWhenIdle = *op.OnlyWhenIdle
		}
		if op.Accepts != nil {
			g.Routing.Accepts = slices.Clone(*op.Accepts)
		}
		return nil
	case "add-port":
		if op.Port <= 0 || op.Port > 65535 {
			return errors.New("port must be 1-65535")
		}
		if !slices.Contains(g.Grants.Forward.Ports, op.Port) {
			g.Grants.Forward.Ports = append(g.Grants.Forward.Ports, op.Port)
		}
		return nil
	case "remove-port":
		g.Grants.Forward.Ports = slices.DeleteFunc(g.Grants.Forward.Ports, func(p int) bool { return p == op.Port })
		return nil
	}
	return fmt.Errorf("unknown op %q", op.Op)
}

// Describe 是给本机确认看的一句话。
func (op Op) Describe() string {
	switch op.Op {
	case "allow":
		return "借出 " + op.Cap
	case "deny":
		return "停止借出 " + op.Cap
	case "pause":
		if op.Value != nil && !*op.Value {
			return "恢复借出"
		}
		return "暂停借出"
	case "resume":
		return "恢复借出"
	case "note":
		return "修改分工说明"
	case "routing":
		return "修改接单偏好"
	case "add-port":
		return fmt.Sprintf("借出本机端口 %d", op.Port)
	case "remove-port":
		return fmt.Sprintf("停止借出本机端口 %d", op.Port)
	}
	return op.Op
}

// Pending 是一条等本机确认的放宽请求。
type Pending struct {
	ID          string `json:"id"`
	RequestID   string `json:"request_id,omitempty"`
	At          string `json:"at"`
	RequestedBy string `json:"requested_by,omitempty"`
	Reason      string `json:"reason,omitempty"`
	Ops         []Op   `json:"ops"`
	Summary     string `json:"summary"`
}

// PendingTTL 是放宽请求等本机确认的最长时间。
const PendingTTL = 24 * time.Hour

// PendingStore 是授权文件旁边的 grants-pending.json：等本机确认的放宽请求。
type PendingStore struct {
	path string
	mu   sync.Mutex
}

// NewPendingStore 用授权文件所在目录。
func NewPendingStore(s *Store) *PendingStore {
	return &PendingStore{path: filepath.Join(filepath.Dir(s.Path()), "grants-pending.json")}
}

// Path 返回文件路径。
func (p *PendingStore) Path() string { return p.path }

func (p *PendingStore) loadLocked() []Pending {
	var list []Pending
	b, err := os.ReadFile(p.path)
	if err != nil {
		return nil
	}
	if json.Unmarshal(b, &list) != nil {
		return nil
	}
	now := time.Now()
	return slices.DeleteFunc(list, func(x Pending) bool {
		t, err := time.Parse(time.RFC3339, x.At)
		return err != nil || now.Sub(t) > PendingTTL
	})
}

func (p *PendingStore) saveLocked(list []Pending) error {
	if list == nil {
		list = []Pending{}
	}
	return writeJSONAtomic(p.path, list, 0o600)
}

// List 返回所有未过期的请求。
func (p *PendingStore) List() []Pending {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.loadLocked()
}

// Add 记一条请求，返回它。
func (p *PendingStore) Add(x Pending) (Pending, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if x.ID == "" {
		b := make([]byte, 4)
		rand.Read(b)
		x.ID = hex.EncodeToString(b)
	}
	if x.At == "" {
		x.At = time.Now().UTC().Format(time.RFC3339)
	}
	if x.Summary == "" {
		var parts []string
		for _, op := range x.Ops {
			parts = append(parts, op.Describe())
		}
		x.Summary = strings.Join(parts, "；")
	}
	list := p.loadLocked()
	list = append(list, x)
	return x, p.saveLocked(list)
}

// Take 取出并删除一条请求。
func (p *PendingStore) Take(id string) (Pending, bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	list := p.loadLocked()
	i := slices.IndexFunc(list, func(x Pending) bool { return x.ID == id || x.RequestID == id })
	if i < 0 {
		return Pending{}, false, nil
	}
	x := list[i]
	list = slices.Delete(list, i, i+1)
	return x, true, p.saveLocked(list)
}

// RequestOutcome 是处理一次修改请求的结果，设备用 DeviceEvent grants-request 回给云电脑。
type RequestOutcome struct {
	RequestID string `json:"request_id,omitempty"`
	// applied：全部生效；pending：全部等本机确认；partial：收窄的已生效，放宽的等确认；rejected：请求有错。
	Status    string   `json:"status"`
	PendingID string   `json:"pending_id,omitempty"`
	Applied   []string `json:"applied,omitempty"`
	Waiting   []string `json:"waiting,omitempty"`
	Error     string   `json:"error,omitempty"`
	Version   uint64   `json:"version,omitempty"`
}

// HandleRequest 处理一次来自别处（云电脑、别的设备）的修改请求（2.8 第 2 条）：
// 逐条判断，收窄的立即写进授权文件，放宽的放进 PendingStore 等本机确认。
func HandleRequest(s *Store, p *PendingStore, requestID, requestedBy, reason string, ops []Op) RequestOutcome {
	out := RequestOutcome{RequestID: requestID}
	cur, err := s.Load()
	if err != nil {
		out.Status, out.Error = "rejected", err.Error()
		return out
	}
	var narrow, wide []Op
	for _, op := range ops {
		next := cur.Clone()
		if err := op.Apply(next); err != nil {
			out.Status, out.Error = "rejected", err.Error()
			return out
		}
		if Widens(cur, next) {
			wide = append(wide, op)
		} else {
			narrow = append(narrow, op)
		}
	}
	if len(narrow) > 0 {
		g, err := s.Update(func(g *Grants) error {
			for _, op := range narrow {
				if err := op.Apply(g); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			out.Status, out.Error = "rejected", err.Error()
			return out
		}
		out.Version = g.Version
		for _, op := range narrow {
			out.Applied = append(out.Applied, op.Describe())
		}
	}
	if len(wide) > 0 {
		x, err := p.Add(Pending{RequestID: requestID, RequestedBy: requestedBy, Reason: reason, Ops: wide})
		if err != nil {
			out.Status, out.Error = "rejected", err.Error()
			return out
		}
		out.PendingID = x.ID
		for _, op := range wide {
			out.Waiting = append(out.Waiting, op.Describe())
		}
	}
	switch {
	case len(wide) == 0:
		out.Status = "applied"
	case len(narrow) == 0:
		out.Status = "pending"
	default:
		out.Status = "partial"
	}
	return out
}

// Confirm 在本机确认一条放宽请求：应用它的全部修改。
func Confirm(s *Store, p *PendingStore, id string) (*Grants, Pending, error) {
	x, ok, err := p.Take(id)
	if err != nil {
		return nil, x, err
	}
	if !ok {
		return nil, x, fmt.Errorf("no pending request %q", id)
	}
	g, err := s.Update(func(g *Grants) error {
		for _, op := range x.Ops {
			if err := op.Apply(g); err != nil {
				return err
			}
		}
		return nil
	})
	return g, x, err
}
