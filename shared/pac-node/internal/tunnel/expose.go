package tunnel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 设备节点把本机的几个回环端口开到私网地址上（ARCHITECTURE 1.5「设备节点」）：
// 账户自己的设备和云电脑经私网连进来，pac-node 再转给 127.0.0.1。
// 端口和去向由 App 写在一个 JSON 文件里，pac-node 每两秒看一次，有变化就照着改，不用重启。

// PeerKind 是连进来的对端是谁。
type PeerKind int

const (
	PeerOther PeerKind = iota // 别的账户，或认不出来
	PeerMine                  // 同一个账户用户的设备
	PeerCloud                 // 平台发的云电脑（tag:cc-…）
)

// Allow 是一个端口放行谁：devices 只放行本账户的设备；devices+cloud 再加上本账户的云电脑。
// 跨账户的连接 headscale 的规则本来就不放行，这里再挡一次。
const (
	AllowDevices      = "devices"
	AllowDevicesCloud = "devices+cloud"
)

// ExposedPort 是一个私网端口的去向。
type ExposedPort struct {
	Target string `json:"target"` // 本机回环地址 host:port
	Allow  string `json:"allow"`
}

// PairHook 让别的设备向这台设备申请服务端配对凭证。pac-node 在私网端口上接请求，
// 核对来者是本账户的设备，再带上令牌转给 App 主进程的回环端点。
type PairHook struct {
	Port  int    `json:"port"`
	URL   string `json:"url"`
	Token string `json:"token"`
}

// ExposeConfig 是 App 写的文件内容。
type ExposeConfig struct {
	Ports map[string]ExposedPort `json:"ports"`
	Pair  *PairHook              `json:"pair,omitempty"`
}

// LoadExposeConfig 读文件；文件不存在时返回空配置。
func LoadExposeConfig(path string) (ExposeConfig, error) {
	var c ExposeConfig
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	return c, c.validate()
}

func (c ExposeConfig) validate() error {
	for p, e := range c.Ports {
		if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
			return fmt.Errorf("expose: bad port %q", p)
		}
		if err := mustLoopbackTarget(e.Target); err != nil {
			return err
		}
		if e.Allow != AllowDevices && e.Allow != AllowDevicesCloud {
			return fmt.Errorf("expose: port %s: allow must be %q or %q", p, AllowDevices, AllowDevicesCloud)
		}
	}
	if c.Pair != nil {
		if c.Pair.Port < 1 || c.Pair.Port > 65535 {
			return fmt.Errorf("expose: bad pair port %d", c.Pair.Port)
		}
		if _, ok := c.Ports[strconv.Itoa(c.Pair.Port)]; ok {
			return fmt.Errorf("expose: pair port %d is also a forwarded port", c.Pair.Port)
		}
		if !strings.HasPrefix(c.Pair.URL, "http://127.0.0.1:") {
			return errors.New("expose: pair url must be http://127.0.0.1:…")
		}
	}
	return nil
}

func mustLoopbackTarget(addr string) error {
	h, _, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("expose: target %q: %w", addr, err)
	}
	if ip := net.ParseIP(h); h != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return fmt.Errorf("expose: target %q must be a loopback address", addr)
	}
	return nil
}

func (k PeerKind) allowed(allow string) bool {
	return k == PeerMine || (k == PeerCloud && allow == AllowDevicesCloud)
}

// Exposer 按配置文件在私网端口上监听。listen 和 classify 由调用方给（tsnet 节点，或测试里的替身）。
type Exposer struct {
	Path     string
	Listen   func(port int) (net.Listener, error)
	Classify func(ctx context.Context, remote string) (PeerKind, string)
	Logf     func(string, ...any)

	mu        sync.Mutex
	cfg       ExposeConfig
	listeners map[int]net.Listener
	stamp     string
}

// Run 每两秒看一次文件，直到 ctx 结束。
func (e *Exposer) Run(ctx context.Context) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		e.Reload(ctx)
		select {
		case <-ctx.Done():
			e.mu.Lock()
			for _, ln := range e.listeners {
				ln.Close()
			}
			e.mu.Unlock()
			return
		case <-t.C:
		}
	}
}

// Ports 是现在正在监听的私网端口。
func (e *Exposer) Ports() []int {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make([]int, 0, len(e.listeners))
	for p := range e.listeners {
		out = append(out, p)
	}
	sort.Ints(out)
	return out
}

// Reload 读一次文件，按需要开、关监听。文件没变就什么也不做。
func (e *Exposer) Reload(ctx context.Context) {
	if e.listeners == nil {
		e.listeners = map[int]net.Listener{}
	}
	stamp := ""
	if fi, err := os.Stat(e.Path); err == nil {
		stamp = fmt.Sprintf("%d/%d", fi.ModTime().UnixNano(), fi.Size())
	}
	e.mu.Lock()
	unchanged := stamp == e.stamp && e.stamp != ""
	e.mu.Unlock()
	if unchanged {
		return
	}
	cfg, err := LoadExposeConfig(e.Path)
	if err != nil {
		// 写了一半或者写错了：保持现状，下次再看。
		e.Logf("expose: %v", err)
		return
	}
	want := map[int]bool{}
	for p := range cfg.Ports {
		n, _ := strconv.Atoi(p)
		want[n] = true
	}
	if cfg.Pair != nil {
		want[cfg.Pair.Port] = true
	}
	e.mu.Lock()
	e.cfg, e.stamp = cfg, stamp
	for p, ln := range e.listeners {
		if !want[p] {
			ln.Close()
			delete(e.listeners, p)
			e.Logf("expose: closed :%d", p)
		}
	}
	var open []int
	for p := range want {
		if _, ok := e.listeners[p]; !ok {
			open = append(open, p)
		}
	}
	e.mu.Unlock()
	for _, p := range open {
		ln, err := e.Listen(p)
		if err != nil {
			e.Logf("expose: listen :%d: %v", p, err)
			e.mu.Lock()
			e.stamp = "" // 下次重试
			e.mu.Unlock()
			continue
		}
		e.mu.Lock()
		e.listeners[p] = ln
		e.mu.Unlock()
		e.Logf("expose: listening on :%d", p)
		go e.serve(ctx, p, ln)
	}
}

func (e *Exposer) current(port int) (ExposedPort, *PairHook, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.cfg.Pair != nil && e.cfg.Pair.Port == port {
		h := *e.cfg.Pair
		return ExposedPort{}, &h, true
	}
	ep, ok := e.cfg.Ports[strconv.Itoa(port)]
	return ep, nil, ok
}

func (e *Exposer) serve(ctx context.Context, port int, ln net.Listener) {
	if _, hook, _ := e.current(port); hook != nil {
		hs := &http.Server{Handler: e.pairHandler(port), ReadHeaderTimeout: 10 * time.Second}
		hs.Serve(ln)
		return
	}
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go e.forward(ctx, port, c)
	}
}

func (e *Exposer) forward(ctx context.Context, port int, c net.Conn) {
	ep, _, ok := e.current(port)
	if !ok {
		c.Close()
		return
	}
	kind, who := e.Classify(ctx, c.RemoteAddr().String())
	if !kind.allowed(ep.Allow) {
		e.Logf("expose: refused %s (%s) on :%d", c.RemoteAddr(), who, port)
		c.Close()
		return
	}
	d := net.Dialer{Timeout: 10 * time.Second}
	t, err := d.DialContext(ctx, "tcp", ep.Target)
	if err != nil {
		e.Logf("expose: :%d -> %s: %v", port, ep.Target, err)
		c.Close()
		return
	}
	pipe(c, t)
}

// pairHandler：POST /pair。只有本账户的设备能要；云电脑（Agent 有 root）不能。
func (e *Exposer) pairHandler(port int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/pair" {
			http.NotFound(w, r)
			return
		}
		_, hook, ok := e.current(port)
		if !ok || hook == nil {
			http.Error(w, "pairing is off", http.StatusServiceUnavailable)
			return
		}
		kind, who := e.Classify(r.Context(), r.RemoteAddr)
		if kind != PeerMine {
			e.Logf("expose: refused pairing for %s (%s)", r.RemoteAddr, who)
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		body, _ := json.Marshal(map[string]string{"peer": who})
		req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, hook.URL, bytes.NewReader(body))
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		req.Header.Set("Authorization", "Bearer "+hook.Token)
		req.Header.Set("Content-Type", "application/json")
		client := http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{Proxy: nil}}
		resp, err := client.Do(req)
		if err != nil {
			http.Error(w, "the App on this device is not running", http.StatusServiceUnavailable)
			return
		}
		defer resp.Body.Close()
		w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
		w.WriteHeader(resp.StatusCode)
		io.Copy(w, io.LimitReader(resp.Body, 64<<10))
	})
}

// ---------------------------------------------------------------- 本机到对端的转发

// Forwards 在本机回环端口上开到私网对端的转发，给 App 的页面用（页面不会说 SOCKS）。
type Forwards struct {
	Dial DialFunc
	Logf func(string, ...any)

	mu   sync.Mutex
	open map[string]net.Listener
}

// Ensure 返回到 target（host:port）的本机地址。local 非 0 时尽量用这个端口，好让 App 存下的地址在重启后不变。
func (f *Forwards) Ensure(ctx context.Context, target string, local int) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.open == nil {
		f.open = map[string]net.Listener{}
	}
	if ln, ok := f.open[target]; ok {
		return ln.Addr().String(), nil
	}
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(local)))
	if err != nil && local != 0 {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return "", err
	}
	f.open[target] = ln
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				dctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				t, err := f.Dial(dctx, "tcp", target)
				cancel()
				if err != nil {
					f.Logf("forward %s: %v", target, err)
					c.Close()
					return
				}
				pipe(c, t)
			}()
		}
	}()
	return ln.Addr().String(), nil
}

// Close 关掉所有转发。
func (f *Forwards) Close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	for k, ln := range f.open {
		ln.Close()
		delete(f.open, k)
	}
}
