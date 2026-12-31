// Package tunnel 是连接的第一跳（ARCHITECTURE 1.1、1.5、1.6）：
// 账户网络（控制面自己的 /api/net，见 pacnet.go）；隐私网关经中继或 HTTP CONNECT 代理；测试用直接 TCP。
package tunnel

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"strings"
	"time"
)

// TsnetConfig 是入网参数。AuthKey 只在第一次入网时需要，之后状态目录里保存着节点密钥。
type TsnetConfig struct {
	ControlURL  string `json:"control_url,omitempty"`
	AuthKey     string `json:"authkey,omitempty"`
	AuthKeyFile string `json:"authkey_file,omitempty"`
	Hostname    string `json:"hostname,omitempty"`
	StateDir    string `json:"state_dir,omitempty"`
	Port        uint16 `json:"port,omitempty"` // 点对点用的 UDP 端口段的起点，0 为随机
	// Verbose 为真时多写一些内部日志。
	Verbose bool `json:"verbose,omitempty"`
}

// ReadAuthKey 返回 AuthKey，或从 AuthKeyFile 读（取第一行，去空白）。
func (c TsnetConfig) ReadAuthKey() (string, error) {
	if c.AuthKey != "" {
		return c.AuthKey, nil
	}
	if c.AuthKeyFile == "" {
		return os.Getenv("PAC_TS_AUTHKEY"), nil
	}
	b, err := os.ReadFile(c.AuthKeyFile)
	if errors.Is(err, os.ErrNotExist) {
		// 常驻的设备节点入网后 App 会删掉凭证文件；之后靠状态目录里的节点密钥。
		return "", nil
	}
	if err != nil {
		return "", err
	}
	line, _, _ := strings.Cut(string(b), "\n")
	return strings.TrimSpace(line), nil
}

// backend 是私网的实现：pacNet（控制面自己记名单，节点之间点对点或经 Cloudflare 中继相连，见 pacnet.go）。
// 原来的 tsnet（Headscale 协调）已在 2026-12-09 随 Headscale 一起退役。
type backend interface {
	ClassifyPeer(ctx context.Context, remote string) Peer
	Close() error
	Listen(network, addr string) (net.Listener, error)
	Dial(ctx context.Context, network, addr string) (net.Conn, error)
	prepareScreen(ip string, route screenRoute)
	prepareSSH(ctx context.Context, hostname string)
	Status(ctx context.Context) (*NodeStatus, error)
	Path(ctx context.Context, host string, ping bool) PeerPath
}

// Node 是一个已入网的节点。用哪种私网由入网地址决定（见 StartNode）。
type Node struct{ backend }

// StartNode 入网，等到能用才返回。logf 不能写 stdout（proxy 模式下 stdout 是 SSH 字节流）。
// 入网地址必须是控制面的 /api/net：Headscale 已经退役。
func StartNode(ctx context.Context, cfg TsnetConfig, logf func(string, ...any)) (*Node, error) {
	if logf == nil {
		logf = log.New(os.Stderr, "", log.LstdFlags).Printf
	}
	if cfg.StateDir == "" {
		return nil, errors.New("node: state dir is required")
	}
	if !isPacNet(cfg.ControlURL) {
		return nil, fmt.Errorf("node: %q is not an account network address (…/api/net); Headscale is no longer supported", cfg.ControlURL)
	}
	b, err := startPacNet(ctx, cfg, logf)
	if err != nil {
		return nil, err
	}
	return &Node{b}, nil
}

type Peer struct {
	Kind PeerKind
	Name string
	Tags []string
}

// Classify 是 ClassifyPeer 不带标签的样子。
func (n *Node) Classify(ctx context.Context, remote string) (PeerKind, string) {
	p := n.ClassifyPeer(ctx, remote)
	return p.Kind, p.Name
}

// PeerPath 是到某个对端的路径信息（1.10「直连 · 18 ms」）。
type PeerPath struct {
	Host          string  `json:"host"`
	IP            string  `json:"ip,omitempty"`
	Online        bool    `json:"online"`
	Path          string  `json:"path"` // direct | relay | unknown
	Relay         string  `json:"relay,omitempty"`
	CurAddr       string  `json:"cur_addr,omitempty"`
	RxBytes       int64   `json:"rx_bytes"`
	TxBytes       int64   `json:"tx_bytes"`
	LatencyMs     float64 `json:"latency_ms,omitempty"`
	SSHRecoveryMs int64   `json:"ssh_recovery_ms,omitempty"`
	Error         string  `json:"error,omitempty"`
	// Mine：和本节点同一个账户用户的设备。Tags 非空的是云电脑。
	Mine bool     `json:"mine,omitempty"`
	Tags []string `json:"tags,omitempty"`
	OS   string   `json:"os,omitempty"`
}

// NodeStatus 是本节点和对端的概况。
type NodeStatus struct {
	BackendState string     `json:"backend_state"`
	Hostname     string     `json:"hostname"`
	IPs          []string   `json:"ips"`
	Peers        []PeerPath `json:"peers"`
}

// pipe 在两条连接之间双向复制，一边结束后关闭另一边。
func pipe(a, b net.Conn) {
	done := make(chan struct{}, 2)
	cp := func(dst, src net.Conn) {
		io.Copy(dst, src)
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			cw.CloseWrite()
		} else {
			dst.Close()
		}
		done <- struct{}{}
	}
	go cp(a, b)
	go cp(b, a)
	<-done
	<-done
	a.Close()
	b.Close()
}

// Forward 把 ln 上来的每条连接转给 target（云端角色：私网 22 → 本机 sshd）。直到 ctx 结束。
func Forward(ctx context.Context, ln net.Listener, target string, logf func(string, ...any)) error {
	go func() { <-ctx.Done(); ln.Close() }()
	for {
		c, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		go func() {
			d := net.Dialer{Timeout: 10 * time.Second}
			t, err := d.DialContext(ctx, "tcp", target)
			if err != nil {
				logf("forward %s -> %s: %v", c.RemoteAddr(), target, err)
				c.Close()
				return
			}
			pipe(c, t)
		}()
	}
}
