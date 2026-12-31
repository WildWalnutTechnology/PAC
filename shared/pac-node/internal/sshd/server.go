package sshd

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
	"github.com/wuzihuang/pac/pac-node/internal/userenv"
)

// 每条命令的环境里还有这两项：是哪台云电脑、哪个会话。`pac-node screen …` 用它们写活动记录。
const (
	EnvPeer            = "PAC_NODE_PEER"
	EnvSession         = "PAC_NODE_SESSION"
	EnvPeerFingerprint = "PAC_NODE_PEER_FINGERPRINT"
)

const (
	reloadEvery      = 2 * time.Second
	handshakeTimeout = 30 * time.Second
	maxCommandRunes  = 2000
)

// Server 按配置文件在私网的 22 端口上提供 SSH。Listen 和 Classify 由调用方给（tsnet 节点，或测试里的替身）。
type Server struct {
	Path     string
	Listen   func() (net.Listener, error)
	Classify func(ctx context.Context, remote string) tunnel.Peer
	// GatewayDir 给了，名单里走隐私网关的云电脑各有一个 Unix 套接字在这个目录里（gateway.go）。
	GatewayDir string
	HostKey    ssh.Signer
	Log        *ActivityLog
	Logf       func(string, ...any)
	// Env 加在每条命令的环境里（pac-node 自己的路径、屏幕开关文件在哪）。
	Env []string

	env  userenv.Cache
	wake wakeSender

	// syncMu 让 Reload、syncGateways 各自整段执行：Run 的循环之外（测试里）也会直接调它们，
	// 交错时拿着旧名单的那次会关掉另一次刚开的套接字。
	syncMu sync.Mutex

	mu        sync.Mutex
	cfg       Config
	stamp     string
	ln        net.Listener
	listenErr string
	conns     map[*conn]struct{}
	active    map[string]*Session
	ending    int // 已移出 active、结束记录还没写完的会话
	gateways  map[string]*gateway
	gwErr     map[string]string
}

// Session 是正在进行的一次命令、终端或 sftp。
type Session struct {
	Session string `json:"session"`
	Peer    string `json:"peer"`
	Tag     string `json:"tag"`
	Via     string `json:"via,omitempty"`
	Started string `json:"started"`
	Kind    string `json:"kind"`
	Command string `json:"command,omitempty"`
}

// Status 是 GET /ssh 的内容。
type Status struct {
	Listening  bool      `json:"listening"`
	Enabled    bool      `json:"enabled"`
	HostKey    string    `json:"hostKey"`
	Authorized int       `json:"authorized"`
	Sessions   []Session `json:"sessions"`
	// Gateways 是正在听的隐私网关套接字，每台走隐私网关的云电脑一个。
	Gateways []GatewayStatus `json:"gateways"`
}

// Run 每两秒看一次文件、保证监听开着，直到 ctx 结束；结束时断开所有连接，等命令收场后返回。
func (s *Server) Run(ctx context.Context) {
	t := time.NewTicker(reloadEvery)
	defer t.Stop()
	for {
		s.Reload()
		s.listen(ctx)
		s.syncGateways(ctx)
		select {
		case <-ctx.Done():
			s.closeGateways()
			s.mu.Lock()
			if s.ln != nil {
				s.ln.Close()
			}
			for c := range s.conns {
				c.nc.Close()
			}
			s.mu.Unlock()
			// 给还在跑的命令一点时间收到 SIGHUP，也等连接和会话写完结束记录。
			for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
				s.mu.Lock()
				n := len(s.active) + len(s.conns) + s.ending
				s.mu.Unlock()
				if n == 0 {
					break
				}
			}
			return
		case <-t.C:
		}
	}
}

// Reload 读一次文件。写坏的文件保持现状；关掉开关或撤掉一台云电脑时，它已有的连接立刻断开。
func (s *Server) Reload() {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	stamp := ""
	if fi, err := os.Stat(s.Path); err == nil {
		stamp = fmt.Sprintf("%d/%d", fi.ModTime().UnixNano(), fi.Size())
	}
	s.mu.Lock()
	unchanged := stamp == s.stamp && stamp != ""
	s.mu.Unlock()
	if unchanged {
		return
	}
	cfg, err := LoadConfig(s.Path)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stamp = stamp
	if err != nil {
		s.Logf("ssh: %v", err)
		return
	}
	s.cfg = cfg
	for c := range s.conns {
		if !cfg.allows(c.via, c.tag, c.key) {
			c.nc.Close()
		}
	}
}

func (s *Server) listen(ctx context.Context) {
	s.mu.Lock()
	open := s.ln != nil
	s.mu.Unlock()
	if open || ctx.Err() != nil {
		return
	}
	ln, err := s.Listen()
	s.mu.Lock()
	if err != nil {
		if msg := err.Error(); msg != s.listenErr {
			s.listenErr = msg
			s.Logf("ssh: listen: %v", err)
		}
		s.mu.Unlock()
		return
	}
	s.ln, s.listenErr = ln, ""
	s.mu.Unlock()
	s.Logf("ssh: listening on %s", ln.Addr())
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				ln.Close()
				s.mu.Lock()
				if s.ln == ln {
					s.ln = nil
				}
				s.mu.Unlock()
				return
			}
			go s.handle(ctx, c)
		}
	}()
}

// Status 是现在的状态。
func (s *Server) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := Status{
		Listening:  s.ln != nil,
		Enabled:    s.cfg.Enabled,
		HostKey:    strings.TrimSpace(string(ssh.MarshalAuthorizedKey(s.HostKey.PublicKey()))),
		Authorized: len(s.cfg.Authorized),
		Sessions:   make([]Session, 0, len(s.active)),
		Gateways:   s.gatewayStatus(),
	}
	for _, a := range s.active {
		st.Sessions = append(st.Sessions, *a)
	}
	sort.Slice(st.Sessions, func(i, j int) bool {
		a, b := st.Sessions[i], st.Sessions[j]
		return a.Started < b.Started || (a.Started == b.Started && a.Session < b.Session)
	})
	return st
}

// StatusHandler 是本机状态端点上的 GET /ssh。
func (s *Server) StatusHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(s.Status())
	})
}

// conn 是一条通过了认证的连接。
type conn struct {
	srv    *Server
	nc     net.Conn
	id     string
	peer   string
	tag    string
	via    string
	key    []byte
	remote string
	env    []string

	mu  sync.Mutex
	seq int
}

// origin 是一条连接在握手之前就知道的事：从哪条路来、对端是哪台云电脑。
type origin struct {
	via    string
	remote string
	peer   string
	// tag 只用于拒绝时的记录；放行以 entries 为准。
	tag string
	// refuse 不为空：不握手，直接拒绝。
	refuse string
	// entries 是名单里和这个对端对得上的项，握手时出示的公钥要等于其中一项的。
	entries []Authorized
}

// handle 接一条私网来的连接：对端是谁由私网认定。
func (s *Server) handle(ctx context.Context, nc net.Conn) {
	remote := nc.RemoteAddr().String()
	peer := s.Classify(ctx, remote)
	s.mu.Lock()
	cfg := s.cfg
	s.mu.Unlock()

	o := origin{via: ViaTailnet, remote: remote, peer: peer.Name}
	if peer.Kind == tunnel.PeerCloud && len(peer.Tags) > 0 {
		o.tag = peer.Tags[0]
	}
	switch {
	case !cfg.Enabled:
		o.refuse = "disabled"
	case peer.Kind != tunnel.PeerCloud:
		o.refuse = "not a cloud computer"
	default:
		if o.entries = cfg.forTags(ViaTailnet, peer.Tags); len(o.entries) == 0 {
			o.refuse = "cloud computer not authorized"
		}
	}
	s.serve(nc, o)
}

func (s *Server) serve(nc net.Conn, o origin) {
	remote := o.remote
	refuse := func(reason string) {
		nc.Close()
		s.Logf("ssh: refused %s (%s): %s", remote, o.peer, reason)
		s.Log.Write(Event{Event: "refused", Peer: o.peer, Tag: o.tag, Remote: remote, Via: logVia(o.via), Reason: reason})
	}
	if o.refuse != "" {
		refuse(o.refuse)
		return
	}
	entries := o.entries

	c := &conn{srv: s, nc: nc, id: newID(), peer: o.peer, via: o.via, remote: remote}
	unknownKey := false
	sc := &ssh.ServerConfig{
		ServerVersion: "SSH-2.0-pac-node",
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			k := key.Marshal()
			for _, e := range entries {
				if bytes.Equal(e.key, k) {
					return &ssh.Permissions{Extensions: map[string]string{"tag": e.Tag, "key": string(k), "fingerprint": ssh.FingerprintSHA256(key)}}, nil
				}
			}
			unknownKey = true
			return nil, errors.New("public key not authorized")
		},
	}
	sc.AddHostKey(s.HostKey)
	nc.SetDeadline(time.Now().Add(handshakeTimeout))
	sconn, chans, reqs, err := ssh.NewServerConn(nc, sc)
	if err != nil {
		if unknownKey {
			refuse("public key not authorized")
		} else {
			refuse("handshake: " + err.Error())
		}
		return
	}
	nc.SetDeadline(time.Time{})
	c.tag = sconn.Permissions.Extensions["tag"]
	c.key = []byte(sconn.Permissions.Extensions["key"])
	c.env = append(connEnv(nc), EnvPeerFingerprint+"="+sconn.Permissions.Extensions["fingerprint"])

	s.mu.Lock()
	// 握手期间开关可能已经关了。
	if !s.cfg.allows(c.via, c.tag, c.key) {
		s.mu.Unlock()
		refuse("disabled")
		return
	}
	if s.conns == nil {
		s.conns = map[*conn]struct{}{}
	}
	s.conns[c] = struct{}{}
	s.mu.Unlock()

	s.Log.Write(Event{Event: "session", Session: c.id, Peer: c.peer, Tag: c.tag, Remote: remote, Via: logVia(c.via)})
	// 全局请求只有端口转发（tcpip-forward）和保活，一律回绝。
	go ssh.DiscardRequests(reqs)
	for nch := range chans {
		if nch.ChannelType() != "session" {
			nch.Reject(ssh.Prohibited, "forwarding is not allowed")
			continue
		}
		ch, chReqs, err := nch.Accept()
		if err != nil {
			continue
		}
		c.mu.Lock()
		c.seq++
		id := fmt.Sprintf("%s.%d", c.id, c.seq)
		c.mu.Unlock()
		go (&session{c: c, id: id, ch: ch}).serve(chReqs)
	}
	nc.Close()
	// 先记录再移出：服务停止时等到连接都移出，就说明它们的结束记录已写完。
	s.Log.Write(Event{Event: "end", Session: c.id, Peer: c.peer, Tag: c.tag, Remote: remote, Via: logVia(c.via)})
	s.mu.Lock()
	delete(s.conns, c)
	s.mu.Unlock()
}

// logVia：私网是默认的那条路，记录和状态里不写。
func logVia(via string) string {
	if via == ViaGateway {
		return ViaGateway
	}
	return ""
}

func newID() string {
	var b [4]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func connEnv(nc net.Conn) []string {
	// 经隐私网关来的连接没有地址（本机套接字）：照 OpenSSH 的格式填回环，程序看得出这是 ssh 会话就够了。
	if _, ok := nc.(*net.UnixConn); ok {
		return []string{"SSH_CONNECTION=127.0.0.1 0 127.0.0.1 22", "SSH_CLIENT=127.0.0.1 0 22"}
	}
	rh, rp, _ := net.SplitHostPort(nc.RemoteAddr().String())
	lh, lp, _ := net.SplitHostPort(nc.LocalAddr().String())
	return []string{
		fmt.Sprintf("SSH_CONNECTION=%s %s %s %s", rh, rp, lh, lp),
		fmt.Sprintf("SSH_CLIENT=%s %s %s", rh, rp, lp),
	}
}

func (s *Server) begin(a *Session) {
	a.Started = time.Now().UTC().Format(time.RFC3339)
	s.mu.Lock()
	if s.active == nil {
		s.active = map[string]*Session{}
	}
	s.active[a.Session] = a
	s.mu.Unlock()
}

// end 把会话移出状态；它的结束记录写完后调 ended。服务停止时等这两步都做完。
func (s *Server) end(id string) {
	s.mu.Lock()
	delete(s.active, id)
	s.ending++
	s.mu.Unlock()
}

func (s *Server) ended() {
	s.mu.Lock()
	s.ending--
	s.mu.Unlock()
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}
