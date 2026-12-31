package tunnel

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/relay"
)

// Route 说明第一跳怎么走（控制面下发的「怎么到达」）。
//
//	tailnet       自动：经 `pac-node up` 的 SOCKS 端口（Socks），或在本进程里内嵌 tsnet（Tsnet）
//	ssh-jump      仅中继 · 旧版 SSH 跳板：先 SSH 登录跳板，再开 direct-tcpip 通道到目标，相当于 ssh -J
//	http-connect  仅中继 · 旧版 HTTP 代理：向代理发 CONNECT
//	relay         仅中继：用设备的签名密钥向控制面换票，经中继到云电脑本机的 SSH
//	direct        直接 TCP，测试用
type Route struct {
	Type string `json:"type"`
	// tailnet
	Socks  string       `json:"socks,omitempty"`  // 例如 127.0.0.1:1055
	Status string       `json:"status,omitempty"` // `pac-node up` 的状态端点，用来报告路径
	Tsnet  *TsnetConfig `json:"tsnet,omitempty"`
	// ssh-jump
	Hop *Hop `json:"hop,omitempty"`
	// http-connect
	Proxy string `json:"proxy,omitempty"` // host:port
	// relay
	Relay *RelayRoute `json:"relay,omitempty"`
}

// RelayRoute 使用中继票据，无需跳板凭据。
type RelayRoute struct {
	Control    string `json:"control"`     // 控制面地址（https）
	DeviceID   string `json:"device_id"`   // 这台协同设备的 ID（dev_…）
	ServerID   string `json:"server_id"`   // 云电脑（server-…）
	SigningKey string `json:"signing_key"` // 设备签名私钥文件（PKCS#8 PEM）
}

// Hop 是 SSH 跳板。
type Hop struct {
	Host    string `json:"host"`
	Port    int    `json:"port,omitempty"`
	User    string `json:"user"`
	Key     string `json:"key"`      // 私钥文件路径
	HostKey string `json:"host_key"` // 固定的主机公钥（authorized_keys 格式）
}

// Dialer 是建好的第一跳。
type Dialer interface {
	DialContext(ctx context.Context, network, addr string) (net.Conn, error)
	// Path 返回当前到 host 的路径：direct | relay | gateway，不知道时返回空。
	Path(ctx context.Context, host string) string
	Close() error
}

// NewDialer 按路由建立第一跳。内嵌 tsnet 时会入网（可能要几秒）。
func NewDialer(ctx context.Context, r Route, logf func(string, ...any)) (Dialer, error) {
	switch r.Type {
	case "direct", "":
		return directDialer{}, nil
	case "tailnet":
		if r.Socks != "" {
			return &socksDialer{addr: r.Socks, status: r.Status}, nil
		}
		if r.Tsnet == nil {
			return nil, errors.New("tailnet route needs socks or tsnet")
		}
		n, err := StartNode(ctx, *r.Tsnet, logf)
		if err != nil {
			return nil, err
		}
		return &tsnetDialer{n: n}, nil
	case "ssh-jump":
		if r.Hop == nil {
			return nil, errors.New("ssh-jump route needs hop")
		}
		return newJumpDialer(*r.Hop)
	case "http-connect":
		if r.Proxy == "" {
			return nil, errors.New("http-connect route needs proxy")
		}
		return connectDialer{proxy: r.Proxy}, nil
	case "relay":
		if r.Relay == nil || r.Relay.Control == "" || r.Relay.DeviceID == "" || r.Relay.ServerID == "" || r.Relay.SigningKey == "" {
			return nil, errors.New("relay route needs control, device_id, server_id and signing_key")
		}
		return &relayDialer{route: *r.Relay, client: RelayClient()}, nil
	}
	return nil, fmt.Errorf("unknown route type %q", r.Type)
}

// RelayClient 是到控制面和中继的客户端；测试里换成信任测试证书的那个。
var RelayClient = func() relay.Client { return relay.Client{} }

type relayDialer struct {
	route  RelayRoute
	client relay.Client
}

// DialContext 不看 addr：中继那一头的云电脑只连自己的 127.0.0.1:22。
func (d *relayDialer) DialContext(ctx context.Context, _, _ string) (net.Conn, error) {
	pemBytes, err := os.ReadFile(d.route.SigningKey)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(pemBytes)
	if block == nil {
		return nil, errors.New("relay route: signing key is not PEM")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("relay route: signing key: %w", err)
	}
	key, ok := parsed.(ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("relay route: signing key is %T, not ed25519", parsed)
	}
	ticket, err := d.client.SignedTicket(ctx, d.route.Control, relay.ChannelKey, d.route.DeviceID, d.route.ServerID, key)
	if err != nil {
		return nil, err
	}
	return d.client.Dial(ctx, ticket)
}
func (d *relayDialer) Path(context.Context, string) string { return "gateway" }
func (d *relayDialer) Close() error                        { return nil }

type directDialer struct{}

func (directDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	var d net.Dialer
	return d.DialContext(ctx, network, addr)
}
func (directDialer) Path(context.Context, string) string { return "direct" }
func (directDialer) Close() error                        { return nil }

type socksDialer struct{ addr, status string }

func (s *socksDialer) DialContext(ctx context.Context, _, addr string) (net.Conn, error) {
	return DialSOCKS(ctx, s.addr, addr)
}
func (s *socksDialer) Path(ctx context.Context, host string) string {
	if s.status == "" {
		return ""
	}
	pp, err := FetchPath(ctx, s.status, host, false)
	if err != nil || pp.Path == "unknown" {
		return ""
	}
	return pp.Path
}
func (s *socksDialer) Close() error { return nil }

type tsnetDialer struct{ n *Node }

func (t *tsnetDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return t.n.Dial(ctx, network, addr)
}
func (t *tsnetDialer) Path(ctx context.Context, host string) string {
	if p := t.n.Path(ctx, host, false).Path; p != "unknown" {
		return p
	}
	return ""
}
func (t *tsnetDialer) Close() error { return t.n.Close() }

// ---------------------------------------------------------------- SSH 跳板

// ParseHostKey 解析 authorized_keys 格式的主机公钥。
func ParseHostKey(s string) (ssh.PublicKey, error) {
	k, _, _, _, err := ssh.ParseAuthorizedKey([]byte(s))
	if err != nil {
		return nil, fmt.Errorf("parse host key: %w", err)
	}
	return k, nil
}

// ErrHostKeyMismatch 表示对方的主机公钥和固定的不一致。不提示、不重试。
var ErrHostKeyMismatch = errors.New("ssh host key mismatch")

// PinnedHostKey 返回只接受 want 的主机公钥校验函数。
func PinnedHostKey(want ssh.PublicKey) ssh.HostKeyCallback {
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		if !bytes.Equal(key.Marshal(), want.Marshal()) {
			return fmt.Errorf("%w for %s: got %s", ErrHostKeyMismatch, hostname, ssh.FingerprintSHA256(key))
		}
		return nil
	}
}

type jumpDialer struct {
	hop     Hop
	cfg     *ssh.ClientConfig
	mu      sync.Mutex
	current *hopTransport
	live    map[*hopTransport]struct{}
	closed  bool
}

// A timed-out channel open retires the hop for future dials. Existing streams keep it alive.
type hopTransport struct {
	client *ssh.Client
	users  int
}

type hopStream struct {
	net.Conn
	release func()
}

func (s *hopStream) CloseWrite() error {
	if w, ok := s.Conn.(interface{ CloseWrite() error }); ok {
		return w.CloseWrite()
	}
	return s.Close()
}

func (s *hopStream) Close() error {
	err := s.Conn.Close()
	s.release()
	return err
}

func newJumpDialer(h Hop) (*jumpDialer, error) {
	keyPEM, err := os.ReadFile(h.Key)
	if err != nil {
		return nil, fmt.Errorf("hop key: %w", err)
	}
	signer, err := ssh.ParsePrivateKey(keyPEM)
	if err != nil {
		return nil, fmt.Errorf("hop key: %w", err)
	}
	hk, err := ParseHostKey(h.HostKey)
	if err != nil {
		return nil, err
	}
	if h.Port == 0 {
		h.Port = 22
	}
	return &jumpDialer{hop: h, cfg: &ssh.ClientConfig{
		User:              h.User,
		Auth:              []ssh.AuthMethod{ssh.PublicKeys(signer)},
		HostKeyCallback:   PinnedHostKey(hk),
		HostKeyAlgorithms: hostKeyAlgos(hk),
		Timeout:           15 * time.Second,
	}}, nil
}

// hostKeyAlgos 让服务器出示和固定公钥同类型的主机密钥。
func hostKeyAlgos(k ssh.PublicKey) []string {
	if k.Type() == ssh.KeyAlgoRSA {
		return []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256, ssh.KeyAlgoRSA}
	}
	return []string{k.Type()}
}

func (j *jumpDialer) acquire(ctx context.Context) (*hopTransport, bool, error) {
	j.mu.Lock()
	if j.closed {
		j.mu.Unlock()
		return nil, false, net.ErrClosed
	}
	if h := j.current; h != nil {
		h.users++
		j.mu.Unlock()
		return h, true, nil
	}
	j.mu.Unlock()

	addr := net.JoinHostPort(j.hop.Host, strconv.Itoa(j.hop.Port))
	var d net.Dialer
	raw, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, false, err
	}
	client, err := SSHClient(ctx, raw, addr, j.cfg)
	if err != nil {
		return nil, false, err
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.closed {
		client.Close()
		return nil, false, net.ErrClosed
	}
	if j.current == nil {
		j.current = &hopTransport{client: client}
		if j.live == nil {
			j.live = make(map[*hopTransport]struct{})
		}
		j.live[j.current] = struct{}{}
	} else {
		client.Close()
	}
	j.current.users++
	return j.current, false, nil
}

func (j *jumpDialer) release(h *hopTransport, retire bool) {
	j.mu.Lock()
	if retire && j.current == h {
		j.current = nil
	}
	h.users--
	_, live := j.live[h]
	closeClient := live && h.users == 0 && j.current != h
	if closeClient {
		delete(j.live, h)
	}
	j.mu.Unlock()
	if closeClient {
		h.client.Close()
	}
}

func (j *jumpDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for attempt := 0; ; attempt++ {
		h, reused, err := j.acquire(ctx)
		if err != nil {
			return nil, fmt.Errorf("hop: %w", err)
		}
		openCtx := ctx
		cancel := context.CancelFunc(func() {})
		canRetry := reused && attempt == 0
		if canRetry {
			// Reserve the rest of the caller's budget for a new hop if this cached one is silent.
			openCtx, cancel = context.WithTimeout(ctx, 1500*time.Millisecond)
		}
		stream, err := h.client.DialContext(openCtx, "tcp", addr)
		cancel()
		if err == nil {
			return &hopStream{Conn: stream, release: sync.OnceFunc(func() { j.release(h, false) })}, nil
		}
		var rejected *ssh.OpenChannelError
		failedHop := !errors.As(err, &rejected)
		j.release(h, failedHop)
		if !canRetry || !failedHop || ctx.Err() != nil {
			return nil, err
		}
	}

}

func (j *jumpDialer) Path(context.Context, string) string { return "gateway" }
func (j *jumpDialer) Close() error {
	j.mu.Lock()
	j.closed = true
	hops := j.live
	j.current = nil
	j.live = nil
	j.mu.Unlock()
	var err error
	for h := range hops {
		err = errors.Join(err, h.client.Close())
	}
	return err
}

// SSHClient 在 conn 上做 SSH 握手，ctx 结束时放弃。
func SSHClient(ctx context.Context, conn net.Conn, addr string, cfg *ssh.ClientConfig) (*ssh.Client, error) {
	stopCancel := context.AfterFunc(ctx, func() { conn.Close() })
	if cfg.Timeout > 0 {
		conn.SetDeadline(time.Now().Add(cfg.Timeout))
	}
	sc, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
	if !stopCancel() {
		conn.Close()
		return nil, ctx.Err()
	}
	if err != nil {
		conn.Close()
		return nil, err
	}
	conn.SetDeadline(time.Time{})
	return ssh.NewClient(sc, chans, reqs), nil
}

// ---------------------------------------------------------------- HTTP CONNECT

type connectDialer struct {
	proxy string
	auth  string // "user:password"，空为不带凭据
}

// DialHTTPConnect 经 HTTP 代理的 CONNECT 拨到 addr。auth 是 "user:password"，可为空。
func DialHTTPConnect(ctx context.Context, proxy, auth, addr string) (net.Conn, error) {
	return connectDialer{proxy: proxy, auth: auth}.DialContext(ctx, "tcp", addr)
}

func (c connectDialer) DialContext(ctx context.Context, _, addr string) (tunnel net.Conn, err error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "tcp", c.proxy)
	if err != nil {
		return nil, err
	}
	// Cancellation applies to CONNECT negotiation only. A returned tunnel outlives ctx.
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer func() {
		if !stop() {
			tunnel, err = nil, ctx.Err()
		}
	}()
	if dl, ok := ctx.Deadline(); ok {
		conn.SetDeadline(dl)
	} else {
		conn.SetDeadline(time.Now().Add(20 * time.Second))
	}
	authHeader := ""
	if c.auth != "" {
		authHeader = "Proxy-Authorization: Basic " + base64.StdEncoding.EncodeToString([]byte(c.auth)) + "\r\n"
	}
	fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n%s\r\n", addr, addr, authHeader)
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		conn.Close()
		return nil, err
	}
	if resp.StatusCode != 200 {
		conn.Close()
		return nil, fmt.Errorf("proxy CONNECT %s: %s", addr, resp.Status)
	}
	conn.SetDeadline(time.Time{})
	if br.Buffered() > 0 {
		return &bufConn{Conn: conn, r: br}, nil
	}
	return conn, nil
}
func (connectDialer) Path(context.Context, string) string { return "gateway" }
func (connectDialer) Close() error                        { return nil }

type bufConn struct {
	net.Conn
	r *bufio.Reader
}

func (b *bufConn) Read(p []byte) (int, error) { return b.r.Read(p) }
