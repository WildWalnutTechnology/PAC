// Package cloud 是 pac-node 的云端角色（ARCHITECTURE 1.5）：
// 用 tsnet 用户态入网，在私网地址的 22 端口接住连接，原样转给本机 sshd。不提供任何能力。
package cloud

import (
	"context"
	"errors"
	"net"
	"net/http"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

// Options 是云端角色的参数。
type Options struct {
	Tsnet      tunnel.TsnetConfig
	SSHTarget  string // 本机 sshd，默认 127.0.0.1:22
	ListenPort string // 私网上监听的端口，默认 22
	StatusAddr string // 可选：本机状态端点，例如 127.0.0.1:1056
	SOCKSAddr  string // 可选：本机 SOCKS5，云电脑经它连本账户设备开放的端口（工作区交给设备时用）
	Logf       func(string, ...any)
}

// Run 入网并转发，直到 ctx 结束。
func Run(ctx context.Context, o Options) error {
	if o.SSHTarget == "" {
		o.SSHTarget = "127.0.0.1:22"
	}
	if o.ListenPort == "" {
		o.ListenPort = "22"
	}
	if o.Tsnet.Port == 0 {
		o.Tsnet.Port = 41641 // 固定端口，云电脑防火墙可以放行它，有利于直连
	}
	n, err := tunnel.StartNode(ctx, o.Tsnet, o.Logf)
	if err != nil {
		return err
	}
	defer n.Close()
	ln, err := n.Listen("tcp", ":"+o.ListenPort)
	if err != nil {
		return err
	}
	if st, err := n.Status(ctx); err == nil {
		o.Logf("cloud: joined tailnet as %s %v; forwarding :%s -> %s", st.Hostname, st.IPs, o.ListenPort, o.SSHTarget)
	}
	if o.StatusAddr != "" {
		sl, err := net.Listen("tcp", o.StatusAddr)
		if err != nil {
			return err
		}
		hs := &http.Server{Handler: tunnel.StatusServer(n), ReadHeaderTimeout: 5 * time.Second}
		go hs.Serve(sl)
		defer hs.Close()
	}
	if o.SOCKSAddr != "" {
		sl, err := net.Listen("tcp", o.SOCKSAddr)
		if err != nil {
			return err
		}
		go func() { <-ctx.Done(); sl.Close() }()
		go tunnel.ServeSOCKS(sl, n.Dial, o.Logf)
	}
	err = tunnel.Forward(ctx, ln, o.SSHTarget, o.Logf)
	if errors.Is(err, net.ErrClosed) {
		err = nil
	}
	return err
}
