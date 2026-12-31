package main

// 设备为仅中继模式的云电脑建立反向通道。
//
// 仅中继模式的云电脑不在私网里。设备节点经中继或旧版跳板登录云电脑，把那边的一个 Unix 套接字反向
// 转发回来。用的是这台设备自己的通道密钥：云电脑上只许它开反向的 Unix 套接字（不能执行命令，
// 不能连云电脑上的端口和套接字）。从这条通道进来的连接交给本机的 SSH 服务端，照样要对上那台
// 云电脑的设备访问公钥。
//
// 没有 App 的设备从账户同步拿到名单（accountLoop）；装了 App 的设备由 App 把名单写进
// --gateway-file（gatewayfile.go）。两种都由节点自己连，所以跟哪个 App 开着没有关系。

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/relay"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

type gatewayHop struct {
	Kind       string   `json:"kind"` // ssh | http
	Host       string   `json:"host"`
	Port       int      `json:"port"`
	Username   string   `json:"username"`
	PrivateKey string   `json:"privateKey,omitempty"`
	HostKeys   []string `json:"hostKeys,omitempty"`
	Password   string   `json:"password,omitempty"`
}

// gatewayTarget 保存仅中继模式的云电脑的路由和标签。
type gatewayTarget struct {
	ServerID string `json:"serverId"`
	Tag      string `json:"tag"`
	Hostname string `json:"hostname"`
	Cloud    struct {
		Host     string   `json:"host"`
		Port     int      `json:"port"`
		User     string   `json:"user"`
		HostKeys []string `json:"hostKeys"`
	} `json:"cloud"`
	Hop gatewayHop `json:"hop"`
	// Relay 非空时使用中继票据，跳过旧版跳板。Control 是控制面的地址，设备用通道密钥
	// 签名向它换票（POST <control>/api/devices/gateway-relay-ticket）。
	Relay *gatewayRelay `json:"relay,omitempty"`
}

type gatewayRelay struct {
	Control string `json:"control"`
}

var (
	gatewayServerID = regexp.MustCompile(`^server-[A-Za-z0-9-]{1,64}$`)
	gatewayDeviceID = regexp.MustCompile(`^tnd_[a-f0-9]{24}$`)
	gatewayCloudTag = regexp.MustCompile(`^tag:cc-[a-z0-9-]{1,40}$`)
)

// gatewayServer 是本机 SSH 服务端接收反向通道的接口。
type gatewayServer interface {
	ServeGateway(nc net.Conn, tag string)
}

type gatewayLink struct {
	spec     string
	hostname string
	cancel   context.CancelFunc

	mu        sync.Mutex
	connected bool
	lastError string
	since     time.Time
}

func (l *gatewayLink) mark(connected bool, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.connected = connected
	l.since = time.Now()
	if err != nil {
		l.lastError = err.Error()
	} else if connected {
		l.lastError = ""
	}
}

// gatewayStatus 是一条通道现在的样子，状态端点的 /gateway 给 App 看。
type gatewayStatus struct {
	ServerID  string    `json:"serverId"`
	Hostname  string    `json:"hostname"`
	Connected bool      `json:"connected"`
	Error     string    `json:"error,omitempty"`
	Since     time.Time `json:"since"`
}

// gatewayLinks 让正在连的通道和账户给的名单一致：每台云电脑一条，断了重连。
type gatewayLinks struct {
	dir      string
	deviceID string
	srv      gatewayServer
	logf     func(string, ...any)

	mu    sync.Mutex
	links map[string]*gatewayLink
}

func newGatewayLinks(dir, deviceID string, srv gatewayServer) *gatewayLinks {
	return &gatewayLinks{dir: dir, deviceID: deviceID, srv: srv, logf: log.Printf, links: map[string]*gatewayLink{}}
}

// Set 换成新的名单；空名单停掉所有通道。
func (g *gatewayLinks) Set(ctx context.Context, targets []gatewayTarget) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.setLocked(ctx, targets)
}

// SetFor 和 Set 一样，只是设备 ID 也可能换了（App 重新登记了这台设备）：换了就先关掉所有通道。
func (g *gatewayLinks) SetFor(ctx context.Context, deviceID string, targets []gatewayTarget) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if deviceID != g.deviceID {
		g.setLocked(ctx, nil)
		g.deviceID = deviceID
	}
	g.setLocked(ctx, targets)
}

// Status 列出每条通道连没连上。
func (g *gatewayLinks) Status() []gatewayStatus {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := make([]gatewayStatus, 0, len(g.links))
	for id, link := range g.links {
		link.mu.Lock()
		out = append(out, gatewayStatus{ServerID: id, Hostname: link.hostname, Connected: link.connected, Error: link.lastError, Since: link.since})
		link.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ServerID < out[j].ServerID })
	return out
}

func (g *gatewayLinks) setLocked(ctx context.Context, targets []gatewayTarget) {
	want := map[string]gatewayTarget{}
	for _, t := range targets {
		if gatewayServerID.MatchString(t.ServerID) && gatewayCloudTag.MatchString(t.Tag) && gatewayDeviceID.MatchString(g.deviceID) {
			want[t.ServerID] = t
		}
	}
	for id, link := range g.links {
		t, ok := want[id]
		spec, _ := json.Marshal(t)
		if !ok || string(spec) != link.spec {
			link.cancel()
			delete(g.links, id)
			os.Remove(g.hopKeyPath(id))
			g.logf("gateway: channel to %s closed", id)
		}
	}
	for id, t := range want {
		if g.links[id] != nil {
			continue
		}
		spec, _ := json.Marshal(t)
		lctx, cancel := context.WithCancel(ctx)
		link := &gatewayLink{spec: string(spec), hostname: t.Hostname, cancel: cancel, since: time.Now()}
		g.links[id] = link
		go g.run(lctx, t, link)
	}
}

func (g *gatewayLinks) hopKeyPath(serverID string) string {
	return filepath.Join(g.dir, "gateway", serverID+".hop")
}

var errGatewayKeyPending = errors.New("waiting for a signed-in instance of PAC to sync the device channel key")

func (g *gatewayLinks) run(ctx context.Context, t gatewayTarget, link *gatewayLink) {
	started := time.Now()
	delay := time.Second
	for ctx.Err() == nil {
		err := g.serve(ctx, t, link)
		if ctx.Err() != nil {
			return
		}
		link.mu.Lock()
		if link.connected && time.Since(link.since) >= time.Minute {
			delay = time.Second
		}
		link.mu.Unlock()
		link.mark(false, err)
		wait, next := gatewayRetry(err, delay, time.Since(started))
		delay = next
		g.logf("gateway: channel to %s: %v; again in %s", t.Hostname, err, wait)
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// While this device has no network an attempt reaches no server, so it can look again
// soon and be back seconds after the network is.
const gatewayOfflineRetry = 5 * time.Second

func gatewayRetry(err error, delay, age time.Duration) (wait, next time.Duration) {
	switch {
	case errors.Is(err, relay.ErrRateLimited):
		delay = max(delay, 30*time.Second)
	case errors.Is(err, relay.ErrRefused):
		delay = max(delay, 5*time.Second)
	case errors.Is(err, errGatewayKeyPending) && age < 90*time.Second:
		// On a newly authorized link the App may still be applying its next
		// key list. Bound the extra wait only for that initial sync window.
		delay = min(delay, 3*time.Second)
	case errors.Is(err, relay.ErrPairingWait), errors.Is(err, relay.ErrTicketTimeout):
		// A pairing or ticket timeout already spent its wait budget. Avoid a further minute
		// during which a recovered cloud cannot open its reverse channel.
		delay = min(delay, 8*time.Second)
	}
	wait = delay
	if relay.IsOffline(err) {
		// next keeps growing: an attempt that does reach a server backs off as before.
		wait = min(wait, gatewayOfflineRetry)
	}
	return wait + rand.N(wait/4), min(delay*2, time.Minute)
}

// gatewayRelayClient 是到控制面和中继的客户端；测试里换成信任测试证书的那个。
var gatewayRelayClient = func() relay.Client { return relay.Client{} }

// relayHop 用通道密钥向控制面换一张票，经中继连到云电脑本机的 SSH。云电脑那一头只连
// 127.0.0.1:22，不由这里指定地址。
func (g *gatewayLinks) relayHop(ctx context.Context, t gatewayTarget, deviceID string) (net.Conn, error) {
	keyBytes, err := os.ReadFile(filepath.Join(g.dir, "gateway_ed25519_key"))
	if err != nil {
		return nil, err
	}
	raw, err := ssh.ParseRawPrivateKey(keyBytes)
	if err != nil {
		return nil, fmt.Errorf("gateway key: %w", err)
	}
	key, ok := raw.(*ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("gateway key is %T, not ed25519", raw)
	}
	client := gatewayRelayClient()
	ticket, err := client.SignedTicket(ctx, t.Relay.Control, relay.GatewayKey, deviceID, t.ServerID, *key)
	if err != nil {
		return nil, err
	}
	return client.Dial(ctx, ticket)
}

// firstHop 经跳板拨到云电脑的 SSH 端口。
func (g *gatewayLinks) firstHop(ctx context.Context, t gatewayTarget, addr string) (net.Conn, func(), error) {
	hop := net.JoinHostPort(t.Hop.Host, strconv.Itoa(t.Hop.Port))
	switch t.Hop.Kind {
	case "http":
		conn, err := tunnel.DialHTTPConnect(ctx, hop, t.Hop.Username+":"+t.Hop.Password, addr)
		return conn, func() {}, err
	case "ssh":
		keyPath := g.hopKeyPath(t.ServerID)
		if err := writeFileAtomic(keyPath, []byte(t.Hop.PrivateKey), 0o600); err != nil {
			return nil, nil, err
		}
		dialer, err := tunnel.NewDialer(ctx, tunnel.Route{Type: "ssh-jump", Hop: &tunnel.Hop{Host: t.Hop.Host, Port: t.Hop.Port, User: t.Hop.Username, Key: keyPath, HostKey: pickHostKey(t.Hop.HostKeys)}}, g.logf)
		if err != nil {
			return nil, nil, err
		}
		conn, err := dialer.DialContext(ctx, "tcp", addr)
		if err != nil {
			dialer.Close()
			return nil, nil, err
		}
		return conn, func() { dialer.Close() }, nil
	}
	return nil, nil, fmt.Errorf("unknown hop kind %q", t.Hop.Kind)
}

// serve 连一次：经跳板登录云电脑，请它把这台设备的套接字反向转发过来，然后一直接连接。
func (g *gatewayLinks) serve(ctx context.Context, t gatewayTarget, link *gatewayLink) error {
	g.mu.Lock()
	deviceID := g.deviceID
	g.mu.Unlock()
	keyBytes, err := os.ReadFile(filepath.Join(g.dir, "gateway_ed25519_key"))
	if err != nil {
		return err
	}
	signer, err := ssh.ParsePrivateKey(keyBytes)
	if err != nil {
		return fmt.Errorf("gateway key: %w", err)
	}
	hostKey, err := tunnel.ParseHostKey(pickHostKey(t.Cloud.HostKeys))
	if err != nil {
		return fmt.Errorf("cloud computer host key: %w", err)
	}
	port := t.Cloud.Port
	if port == 0 {
		port = 22
	}
	addr := net.JoinHostPort(t.Cloud.Host, strconv.Itoa(port))
	dctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	var conn net.Conn
	closeHop := func() {}
	if t.Relay != nil {
		conn, err = g.relayHop(dctx, t, deviceID)
	} else {
		conn, closeHop, err = g.firstHop(dctx, t, addr)
	}
	if err != nil {
		return fmt.Errorf("gateway hop: %w", err)
	}
	defer closeHop()
	user := t.Cloud.User
	if user == "" {
		user = "pac"
	}
	transport := &gatewayTransport{Conn: conn}
	client, err := tunnel.SSHClient(dctx, transport, addr, &ssh.ClientConfig{
		User:              user,
		Auth:              []ssh.AuthMethod{ssh.PublicKeys(signer)},
		HostKeyCallback:   tunnel.PinnedHostKey(hostKey),
		HostKeyAlgorithms: []string{hostKey.Type()},
		Timeout:           30 * time.Second,
	})
	if err != nil {
		if strings.Contains(err.Error(), "unable to authenticate") {
			return fmt.Errorf("%w: %w", errGatewayKeyPending, err)
		}
		return err
	}
	defer client.Close()
	// 云电脑那一头的套接字名就是这台设备的 ID；它的 ssh 配置按这个名字来找（computer-link）。
	stopSetup := context.AfterFunc(dctx, func() { client.Close() })
	ln, err := client.ListenUnix("/home/pac/.ssh/" + deviceID + ".sock")
	if !stopSetup() {
		return fmt.Errorf("reverse socket: %w", dctx.Err())
	}
	if err != nil {
		return fmt.Errorf("reverse socket: %w", err)
	}
	defer ln.Close()
	link.mark(true, nil)
	g.logf("gateway: %s can reach this device in relay-only mode", t.Hostname)
	monitor, stop := context.WithCancel(ctx)
	defer stop()
	ended := make(chan error, 1)
	go func() {
		ended <- transport.monitor(monitor, func() error {
			_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
			return err
		})
		client.Close()
	}()
	for {
		nc, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			select {
			case why := <-ended:
				return why
			default:
				return fmt.Errorf("channel closed: %w", err)
			}
		}
		go g.srv.ServeGateway(nc, t.Tag)
	}
}

type gatewayTransport struct {
	net.Conn
	reads atomic.Uint64
}

func (c *gatewayTransport) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	if n > 0 {
		c.reads.Add(1)
	}
	return n, err
}

// Traffic already proves inbound liveness. Still check both directions once a
// minute, and tolerate a queued SSH reply only while bytes are getting through.
func (c *gatewayTransport) monitor(ctx context.Context, ping func() error) error {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	seen, skipped := c.reads.Load(), 0
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
		if current := c.reads.Load(); current != seen && skipped < 3 {
			seen, skipped = current, skipped+1
			continue
		}
		seen, skipped = c.reads.Load(), 0
		alive := make(chan error, 1)
		go func() { alive <- ping() }()
		for attempt, timeout := range [...]time.Duration{20 * time.Second, 10 * time.Second} {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case err := <-alive:
				if err != nil {
					return fmt.Errorf("gateway SSH keepalive: %w", err)
				}
			case <-time.After(timeout):
				if attempt == 0 && c.reads.Load() != seen {
					continue
				}
				return fmt.Errorf("gateway SSH keepalive: %w", context.DeadlineExceeded)
			}
			break
		}
		seen = c.reads.Load()
	}
}
