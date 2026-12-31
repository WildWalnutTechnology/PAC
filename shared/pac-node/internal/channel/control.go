package channel

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/caps"
	"github.com/wuzihuang/pac/pac-node/internal/grants"
	"github.com/wuzihuang/pac/pac-node/internal/version"
)

// ActiveCall 是一个进行中的调用（菜单栏的「谁在用」）。
type ActiveCall struct {
	CallID string        `json:"call_id"`
	Cap    string        `json:"cap"`
	Since  string        `json:"since"`
	Source grants.Source `json:"source"`
	Lease  bool          `json:"lease,omitempty"`
}

// ActiveForward 是一个借出中的本机端口。
type ActiveForward struct {
	CallID string `json:"call_id"`
	Port   int    `json:"port"`
	Since  string `json:"since"`
	Conns  int    `json:"conns"`
}

// Status 是本机状态：连接、谁在用、是否暂停、待确认的授权。
type Status struct {
	State         string           `json:"state"` // starting | connecting | ready | disconnected | error
	Error         string           `json:"error,omitempty"`
	DeviceID      string           `json:"device_id"`
	Name          string           `json:"name"`
	Cloud         string           `json:"cloud"`
	Route         string           `json:"route"`
	Gateway       bool             `json:"gateway"`
	Path          string           `json:"path,omitempty"`
	Version       string           `json:"version"`
	Protocol      uint32           `json:"protocol"`
	CloudProtocol uint32           `json:"cloud_protocol,omitempty"`
	Paused        bool             `json:"paused"`
	GrantsVersion uint64           `json:"grants_version"`
	Offered       []string         `json:"offered"`
	Unsupported   []string         `json:"unsupported"`
	Active        []ActiveCall     `json:"active"`
	Forwards      []ActiveForward  `json:"forwards"`
	Pending       []grants.Pending `json:"pending"`
	RoleNote      string           `json:"role_note,omitempty"`
}

// Status 返回当前状态。
func (c *Client) Status() Status {
	g, err := c.o.Grants.Load()
	if err != nil {
		g = &grants.Grants{}
	}
	st := Status{
		DeviceID: c.o.Config.DeviceID, Name: c.o.Config.Name, Cloud: c.o.Config.Cloud.Host, Route: c.o.Config.Route.Type,
		Gateway: c.gateway, Version: version.Version, Protocol: version.Protocol, Paused: g.Paused, GrantsVersion: g.Version,
		Offered: caps.OfferedOn(g, c.gateway), Unsupported: caps.Unsupported(), Active: []ActiveCall{}, Forwards: []ActiveForward{},
		Pending: c.o.Pending.List(), RoleNote: g.RoleNote,
	}
	if st.Pending == nil {
		st.Pending = []grants.Pending{}
	}
	if st.Offered == nil {
		st.Offered = []string{}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	st.State, st.Error, st.CloudProtocol = c.stateName, c.stateErr, c.cloudProtocol
	if c.sess != nil {
		st.Path, _ = c.sess.path.Load().(string)
	}
	for id, f := range c.inflight {
		st.Active = append(st.Active, ActiveCall{CallID: id, Cap: f.cap, Since: f.since.UTC().Format(time.RFC3339), Source: f.src, Lease: f.leaseID != ""})
	}
	for id, fw := range c.forwards {
		st.Forwards = append(st.Forwards, ActiveForward{CallID: id, Port: fw.port, Since: fw.since.UTC().Format(time.RFC3339), Conns: len(fw.conns)})
	}
	return st
}

// ControlTokenPath 是本机控制端点的令牌文件（只有本机用户能读）。
func ControlTokenPath(stateDir string) string { return filepath.Join(stateDir, "control.token") }

// EnsureControlToken 读或生成本机控制端点的令牌。
func EnsureControlToken(stateDir string) (string, error) {
	p := ControlTokenPath(stateDir)
	if b, err := os.ReadFile(p); err == nil && len(strings.TrimSpace(string(b))) >= 32 {
		return strings.TrimSpace(string(b)), nil
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	tok := hex.EncodeToString(b)
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return "", err
	}
	return tok, os.WriteFile(p, []byte(tok+"\n"), 0o600)
}

// ControlHandler 是本机控制端点（只监听回环地址，带令牌），给 App 的菜单栏用：
//
//	GET  /status                       状态（见 Status）
//	POST /pause      {"paused":bool}   暂停或恢复借出（本机操作，立即生效）
//	POST /stop                         停止所有进行中的调用和转发
//	POST /grants     {"ops":[...]}     在本机改授权（本机操作，就算确认）
//	POST /pending/ID/confirm           确认一条放宽请求
//	POST /pending/ID/reject            拒绝一条放宽请求
func (c *Client) ControlHandler(token string) http.Handler {
	mux := http.NewServeMux()
	writeJSON := func(w http.ResponseWriter, code int, v any) {
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(code)
		json.NewEncoder(w).Encode(v)
	}
	fail := func(w http.ResponseWriter, code int, err error) {
		writeJSON(w, code, map[string]string{"error": err.Error()})
	}
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, c.Status()) })
	mux.HandleFunc("POST /pause", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Paused *bool `json:"paused"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.Paused == nil {
			fail(w, 400, errors.New(`body must be {"paused": true|false}`))
			return
		}
		g, err := c.o.Grants.Update(func(g *grants.Grants) error { g.Paused = *body.Paused; return nil })
		if err != nil {
			fail(w, 500, err)
			return
		}
		c.onGrantsChanged(g)
		writeJSON(w, 200, c.Status())
	})
	mux.HandleFunc("POST /stop", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]int{"stopped": c.StopAll()})
	})
	mux.HandleFunc("POST /grants", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Ops []grants.Op `json:"ops"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body.Ops) == 0 {
			fail(w, 400, errors.New(`body must be {"ops": [...]}`))
			return
		}
		g, err := c.o.Grants.Update(func(g *grants.Grants) error {
			for _, op := range body.Ops {
				if err := op.Apply(g); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			fail(w, 400, err)
			return
		}
		c.onGrantsChanged(g)
		writeJSON(w, 200, c.Status())
	})
	mux.HandleFunc("POST /pending/{id}/{action}", func(w http.ResponseWriter, r *http.Request) {
		id, action := r.PathValue("id"), r.PathValue("action")
		var err error
		switch action {
		case "confirm":
			_, err = c.ConfirmPending(id)
		case "reject":
			err = c.RejectPending(id)
		default:
			fail(w, 404, errors.New("unknown action"))
			return
		}
		if err != nil {
			fail(w, 404, err)
			return
		}
		writeJSON(w, 200, c.Status())
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 只接受本机回环、带令牌的请求；拒绝浏览器跨站请求。
		if r.Header.Get("Origin") != "" {
			fail(w, 403, errors.New("cross-origin requests are not allowed"))
			return
		}
		got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
			fail(w, 401, errors.New("bad token"))
			return
		}
		mux.ServeHTTP(w, r)
	})
}
