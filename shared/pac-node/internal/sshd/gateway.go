package sshd

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// 隐私网关开着的云电脑和这台设备在私网里互不相通。它要控制这台设备时，设备上的 App 自己经跳板
// 连到那台云电脑，把那边的一个 Unix 套接字反向转发到这里的一个 Unix 套接字。每台这样的云电脑
// 一个套接字，放在只有本机用户进得去的目录里（目录 0700、套接字 0600）。
//
// 私网那条路靠私网认定对端；这条路靠套接字：能连上它的只有本机这个用户的进程，而 App 只把
// 某台云电脑的反向通道接到那台云电脑的套接字上。所以从套接字 X 进来的，只认名单里 X 那一台、
// 而且标着走隐私网关的那一项的公钥。别的云电脑的钥匙、同一台云电脑走私网时的名单项，都不通用。

// GatewayStatus 是一个正在听的隐私网关套接字。
type GatewayStatus struct {
	Tag    string `json:"tag"`
	Name   string `json:"name,omitempty"`
	Socket string `json:"socket"`
}

type gateway struct {
	tag  string
	name string
	path string
	ln   net.Listener
}

var gatewayTag = regexp.MustCompile(`^tag:cc-[a-z0-9-]{1,40}$`)

// GatewaySocket 是一台云电脑的套接字路径。路径有长度上限（macOS 104 字节），目录要短。
func GatewaySocket(dir, tag string) string {
	return filepath.Join(dir, strings.TrimPrefix(tag, "tag:")+".sock")
}

// syncGateways 让正在听的套接字和名单一致：开关开着时，名单里每台走隐私网关的云电脑一个。
func (s *Server) syncGateways(ctx context.Context) {
	if s.GatewayDir == "" {
		return
	}
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	s.mu.Lock()
	cfg := s.cfg
	s.mu.Unlock()
	want := map[string]string{}
	if cfg.Enabled && ctx.Err() == nil {
		for _, a := range cfg.Authorized {
			if a.Via == ViaGateway && gatewayTag.MatchString(a.Tag) {
				want[a.Tag] = a.Name
			}
		}
	}

	s.mu.Lock()
	var stale []*gateway
	for tag, g := range s.gateways {
		// 套接字文件被删掉以后没人连得上：关掉重开。
		_, wanted := want[tag]
		if _, err := os.Lstat(g.path); !wanted || err != nil {
			stale = append(stale, g)
			delete(s.gateways, tag)
		}
	}
	var missing []string
	for tag := range want {
		if s.gateways[tag] == nil {
			missing = append(missing, tag)
		}
	}
	s.mu.Unlock()
	for _, g := range stale {
		g.ln.Close()
		os.Remove(g.path)
		s.Logf("ssh: gateway socket of %s closed", g.tag)
	}

	for _, tag := range missing {
		g, err := s.openGateway(tag, want[tag])
		s.mu.Lock()
		if s.gwErr == nil {
			s.gwErr = map[string]string{}
		}
		if err != nil {
			if msg := err.Error(); s.gwErr[tag] != msg {
				s.gwErr[tag] = msg
				s.Logf("ssh: gateway socket of %s: %v", tag, err)
			}
			s.mu.Unlock()
			continue
		}
		delete(s.gwErr, tag)
		if s.gateways == nil {
			s.gateways = map[string]*gateway{}
		}
		s.gateways[tag] = g
		s.mu.Unlock()
		s.Logf("ssh: gateway socket of %s on %s", tag, g.path)
		go s.acceptGateway(g)
	}
}

func (s *Server) openGateway(tag, name string) (*gateway, error) {
	if err := os.MkdirAll(s.GatewayDir, 0o700); err != nil {
		return nil, err
	}
	// 目录可能早就在，权限不一定对。
	if err := os.Chmod(s.GatewayDir, 0o700); err != nil {
		return nil, err
	}
	path := GatewaySocket(s.GatewayDir, tag)
	// 上一次运行留下的套接字文件。
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		ln.Close()
		return nil, err
	}
	return &gateway{tag: tag, name: name, path: path, ln: ln}, nil
}

func (s *Server) acceptGateway(g *gateway) {
	for {
		nc, err := g.ln.Accept()
		if err != nil {
			g.ln.Close()
			s.mu.Lock()
			if s.gateways[g.tag] == g {
				delete(s.gateways, g.tag)
			}
			s.mu.Unlock()
			return
		}
		go s.handleGateway(nc, g.tag)
	}
}

// ServeGateway 接一条经隐私网关从某台云电脑进来的连接，通道由调用方自己建（没有 App 的设备，
// pac-node run 自己经跳板连到云电脑）。认定和从套接字进来的一样：只认名单里那一台走隐私网关的那一项。
func (s *Server) ServeGateway(nc net.Conn, tag string) { s.handleGateway(nc, tag) }

// handleGateway 接一条从某台云电脑的套接字进来的连接：对端只能是那一台。
func (s *Server) handleGateway(nc net.Conn, tag string) {
	s.mu.Lock()
	cfg := s.cfg
	s.mu.Unlock()
	o := origin{via: ViaGateway, remote: ViaGateway, peer: tag, tag: tag}
	entries := cfg.forTags(ViaGateway, []string{tag})
	for _, e := range entries {
		if e.Name != "" {
			o.peer = e.Name
			break
		}
	}
	switch {
	case !cfg.Enabled:
		o.refuse = "disabled"
	case len(entries) == 0:
		o.refuse = "cloud computer not authorized"
	default:
		o.entries = entries
	}
	s.serve(nc, o)
}

func (s *Server) closeGateways() {
	s.mu.Lock()
	open := s.gateways
	s.gateways = nil
	s.mu.Unlock()
	for _, g := range open {
		g.ln.Close()
		os.Remove(g.path)
	}
}

func (s *Server) gatewayStatus() []GatewayStatus {
	out := make([]GatewayStatus, 0, len(s.gateways))
	for _, g := range s.gateways {
		out = append(out, GatewayStatus{Tag: g.tag, Name: g.name, Socket: g.path})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Tag < out[j].Tag })
	return out
}
