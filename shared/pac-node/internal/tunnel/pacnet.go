package tunnel

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/relay"
	"github.com/wuzihuang/pac/pac-node/internal/screen/wire"
	"github.com/wuzihuang/pac/pac-node/internal/sshstream"
)

// pacNet 是不用 Headscale 的私网：控制面记着本账户的节点名单（/api/net），节点之间
// 经中继相连。每个节点在中继上挂着自己的待命连接；要连对端时向控制面要一张票，控制面
// 按规则决定发不发（设备之间、设备到直连云电脑的 22、云电脑到设备的 22 和 3773），
// 对端是谁由控制面写进票里、由中继在配对时告诉被连的一方，不由拨号方自报。
//
// 上层看到的和 tsnet 一样：按私网名字或 100.64 地址拨号，在私网端口上监听，按连进来的
// 地址认对端。第一跳之上仍是端到端的 SSH，中继只看到密文。

const pacNetPath = "/api/net"

// 设备间屏幕是独立协议，不能像 SSH 密文一样经逐跳 WSS 转发。
const screenPort = 3780

func isPacNet(controlURL string) bool {
	u, err := url.Parse(controlURL)
	return err == nil && u.Scheme == "https" && u.Host != "" && strings.TrimRight(u.Path, "/") == pacNetPath
}

type netPeer struct {
	ID       string `json:"id"`
	Hostname string `json:"hostname"`
	IP       string `json:"ip"`
	Kind     string `json:"kind"` // device | cloud
	Tag      string `json:"tag"`
	OS       string `json:"os"`
	Online   bool   `json:"online"`
	Ports    []int  `json:"ports"`
	// Accepts：这个对端可以开本节点的哪些端口。点对点连接上由本节点自己按它检查。
	Accepts []int `json:"accepts"`
	usage   *peerUsage
}

type peerUsage struct {
	rx, tx, relaySSH atomic.Int64
	standby          atomic.Bool
}

func (p netPeer) peer() Peer {
	switch p.Kind {
	case "device":
		return Peer{Kind: PeerMine, Name: p.Hostname}
	case "cloud":
		if strings.HasPrefix(p.Tag, "tag:cc-") {
			return Peer{Kind: PeerCloud, Name: p.Hostname, Tags: []string{p.Tag}}
		}
	}
	return Peer{Kind: PeerOther, Name: p.Hostname}
}

type netMap struct {
	Secret string    `json:"secret,omitempty"`
	Self   netPeer   `json:"self"`
	Peers  []netPeer `json:"peers"`
	// ICE：找点对点路径用的 STUN/TURN；控制面给 null 表示不做点对点。
	ICE       []iceServer `json:"ice"`
	SSHStream int         `json:"sshStream"`
}

var errNetLogin = errors.New("pacnet: this node is no longer in the network")

// PacNetHTTP 是到控制面和中继的 HTTP 客户端，PacNetRefresh 是报到的间隔；测试里换掉（信任测试证书、缩短间隔）。
var PacNetHTTP = func() *http.Client {
	return &http.Client{Transport: &http.Transport{Proxy: nil, ForceAttemptHTTP2: true, MaxIdleConns: 8, IdleConnTimeout: 90 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second}}
}

var PacNetRefresh = 30 * time.Second

type pacNet struct {
	base  string
	http  *http.Client
	relay relay.Client
	file  string
	logf  func(string, ...any)
	stop  context.CancelFunc
	done  sync.WaitGroup

	mu         sync.Mutex
	secret     string
	self       netPeer
	peers      []netPeer
	state      string
	relayURL   string
	mapRequest chan struct{}
	mapChecked time.Time
	probe      *relayProbe
	listeners  map[int]*netListener
	callers    map[string]Peer
	relayDone  <-chan struct{}
	sequence   atomic.Uint32
	ice        []iceServer
	links      map[string]*p2pLink
	cooldown   map[string]time.Time
	udpPort    uint16
	closed     bool
	sshStreams bool
	sessions   map[sshstream.ID]sshBinding
	// Wall-clock time the host app said it was about to be frozen.
	sshSuspended time.Time
	// 拨出去的连接各走了哪条路。
	dialedDirect, dialedRelay atomic.Int64
}

func startPacNet(ctx context.Context, cfg TsnetConfig, logf func(string, ...any)) (*pacNet, error) {
	if err := os.MkdirAll(cfg.StateDir, 0o700); err != nil {
		return nil, err
	}
	key, err := cfg.ReadAuthKey()
	if err != nil {
		return nil, fmt.Errorf("pacnet: read auth key: %w", err)
	}
	// 和 tsnet 一样：控制连接和中继不走系统 HTTP(S) 代理。
	// An embedded iOS node owns its transport, never the host app’s environment.
	if runtime.GOOS != "ios" {
		DisableSystemProxy()
	}
	hostname := cfg.Hostname
	if hostname == "" {
		hostname, _ = os.Hostname()
	}
	client := PacNetHTTP()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	n := &pacNet{base: strings.TrimRight(cfg.ControlURL, "/"), http: client, relay: relay.Client{HTTP: client},
		file: filepath.Join(cfg.StateDir, "pacnet.json"), logf: logf, state: "Starting",
		listeners: make(map[int]*netListener), callers: make(map[string]Peer),
		links: make(map[string]*p2pLink), cooldown: make(map[string]time.Time), udpPort: cfg.Port}
	upCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	if err := n.up(upCtx, key, strings.ToLower(hostname)); err != nil {
		return nil, fmt.Errorf("pacnet up: %w", err)
	}
	run, stop := context.WithCancel(context.Background())
	n.stop = stop
	n.done.Go(func() { n.refresh(run) })
	return n, nil
}

// up 用状态目录里的节点凭证报到；没有、或者已经不认了，就用入网凭证重新加入。
func (n *pacNet) up(ctx context.Context, key, hostname string) error {
	var saved struct {
		Control  string `json:"control"`
		Secret   string `json:"secret"`
		Instance string `json:"instance"`
	}
	data, err := os.ReadFile(n.file)
	if err == nil {
		_ = json.Unmarshal(data, &saved)
	}
	// 这份安装自己的随机标识，随状态目录保存：同名的另一份安装（例如同一台机器上 App 的节点和
	// 协同设备的节点）不会把彼此顶掉，控制面给后来的那个另起名字。
	instance := saved.Instance
	if len(instance) != 32 {
		raw := make([]byte, 16)
		if _, err := rand.Read(raw); err != nil {
			return err
		}
		instance = hex.EncodeToString(raw)
	}
	if err == nil && saved.Control == n.base && saved.Secret != "" {
		n.secret = saved.Secret
		var m netMap
		var err error
		if runtime.GOOS == "ios" {
			m, err = n.mobileStartupMap(ctx, 1800*time.Millisecond)
		} else {
			err = n.retry(ctx, func() error { return n.call(ctx, "/map", map[string]bool{"startup": true}, &m) })
		}
		if err == nil {
			n.apply(m)
			return nil
		}
		if !errors.Is(err, errNetLogin) {
			return err
		}
		n.secret = ""
	}
	if key == "" {
		return errNetLogin
	}
	var m netMap
	err = n.retry(ctx, func() error {
		return n.call(ctx, "/join", map[string]any{"authKey": key, "hostname": hostname, "os": runtime.GOOS, "instance": instance, "startup": true}, &m)
	})
	if err != nil {
		return err
	}
	if m.Secret == "" {
		return errors.New("pacnet: join returned no node credential")
	}
	data, _ = json.Marshal(map[string]string{"control": n.base, "secret": m.Secret, "instance": instance})
	if err := writePrivate(n.file, data); err != nil {
		return err
	}
	n.secret = m.Secret
	n.apply(m)
	return nil
}

func writePrivate(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// retry 只重试「控制面暂时连不上」；被拒绝的请求立刻返回。
func (n *pacNet) retry(ctx context.Context, run func() error) error {
	delay := time.Second
	for {
		err := run()
		var refused *netRefusal
		if err == nil || errors.Is(err, errNetLogin) || errors.As(err, &refused) {
			return err
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(delay):
		}
		delay = min(2*delay, 10*time.Second)
	}
}

type netRefusal struct {
	status int
	body   string
}

func (e *netRefusal) Error() string {
	return fmt.Sprintf("pacnet: control plane answered %d %s", e.status, e.body)
}

func (n *pacNet) call(ctx context.Context, path string, body, out any) error {
	data, err := n.post(ctx, path, body)
	if err != nil {
		return err
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(data, out)
}

func (n *pacNet) post(ctx context.Context, path string, body any) ([]byte, error) {
	return n.postWithReader(ctx, path, body, nil)
}

func (n *pacNet) postWithReader(ctx context.Context, path string, body any, readOK func(context.Context, io.Reader) ([]byte, error)) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.base+path, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	n.mu.Lock()
	secret := n.secret
	n.mu.Unlock()
	if secret != "" && path != "/join" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	res, err := n.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	// A failed endpoint can send headers and then stop sending the body.
	// Observe denial and backoff before a racing channel can be selected.
	status := res.StatusCode
	refused := status >= 400 && status < 500 && status != http.StatusTooManyRequests && status != http.StatusRequestTimeout
	if status == http.StatusUnauthorized {
		return nil, errNetLogin
	}
	// Mobile startup shares a short deadline with a fallback route. Once
	// denied or throttled, never turn a stalled error body into a map retry.
	if runtime.GOOS == "ios" && path == "/map" {
		if refused || status == http.StatusTooManyRequests || status >= 500 && res.Header.Get("Retry-After") != "" {
			return nil, &netRefusal{status: status}
		}
		if status >= 500 {
			return nil, fmt.Errorf("pacnet: control plane answered %d", status)
		}
	}
	if path == "/ticket" {
		switch {
		case refused:
			return nil, &netRefusal{status: status}
		case status == http.StatusTooManyRequests || (status >= 500 && res.Header.Get("Retry-After") != ""):
			return nil, relay.ErrRateLimited
		case status >= 500 && status < 600:
			return nil, fmt.Errorf("pacnet: %w: ticket HTTP %d", relay.ErrServer, status)
		}
	}
	reader := io.LimitReader(res.Body, 1<<20)
	if status == http.StatusOK && readOK != nil {
		return readOK(ctx, reader)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, err
	}
	switch {
	case status == http.StatusOK:
		return data, nil
	case refused:
		return nil, &netRefusal{status, strings.TrimSpace(string(data[:min(len(data), 200)]))}
	}
	return nil, fmt.Errorf("pacnet: control plane answered %d", res.StatusCode)
}

func (n *pacNet) apply(m netMap) {
	n.mu.Lock()
	if n.closed {
		n.mu.Unlock()
		return
	}
	old := make(map[string]*netPeer, len(n.peers))
	for i := range n.peers {
		old[n.peers[i].ID] = &n.peers[i]
	}
	active := make(map[string]bool, len(m.Peers))
	for i := range m.Peers {
		p := &m.Peers[i]
		previous := old[p.ID]
		if previous != nil {
			p.usage = previous.usage
		} else {
			p.usage = nil
		}
		if p.usage == nil {
			p.usage = new(peerUsage)
		}
		active[p.ID] = n.links[p.ID].keepScreenLocked(n.self, m.Self, previous, *p) &&
			!cloudAccessEnded(m.Self, previous, *p)
		if key := screenTURN.key(p.ID); n.links[key] != nil {
			active[key] = n.links[key].keepScreenLocked(n.self, m.Self, previous, *p)
		}
	}
	var removed []*p2pLink
	for id, l := range n.links {
		// A cancelled open should not keep an unused TURN allocation alive.
		// Reap it on a regular map refresh, without penalizing the next dial.
		if !active[id] || m.ICE == nil || (!l.unclaimedUntil.IsZero() && !time.Now().Before(l.unclaimedUntil)) {
			delete(n.links, id)
			removed = append(removed, l)
		}
	}
	n.self, n.peers, n.ice, n.state = m.Self, m.Peers, m.ICE, "Running"
	n.sshStreams = m.SSHStream == 1
	n.pruneSSHLocked()
	n.mu.Unlock()
	for _, l := range removed {
		l.close()
	}
}

// cloudAccessEnded: the owner revoked one direction between two cloud computers. The peer stays in
// the map for the other one, but an SSH session already open on the direct link is not checked
// again, so the link goes and what is still allowed dials anew. The relay rechecks its own tickets.
func cloudAccessEnded(self netPeer, old *netPeer, peer netPeer) bool {
	lost := func(before, after []int) bool { return slices.Contains(before, 22) && !slices.Contains(after, 22) }
	return old != nil && self.Kind == "cloud" && peer.Kind == "cloud" &&
		(lost(old.Accepts, peer.Accepts) || lost(old.Ports, peer.Ports))
}

// refresh 定期向控制面报到（控制面据此判断在线）并取回名单。凭证被吊销时把状态改成
// NeedsLogin，由看护逻辑重启并重新入网（cmd/pac-node watchNodeHealth）。
func (n *pacNet) refresh(ctx context.Context) {
	tick := time.NewTicker(PacNetRefresh)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		n.updateMap(ctx, true)
	}
}

// Multiple status views may miss the same new peer. Share their refresh with
// the regular heartbeat so an older response cannot undo a newer revocation.
func (n *pacNet) updateMap(ctx context.Context, heartbeat bool) {
	n.mu.Lock()
	for n.mapRequest != nil {
		pending := n.mapRequest
		n.mu.Unlock()
		select {
		case <-pending:
			// Share a completed refresh, but retry if its caller canceled.
			heartbeat = false
			n.mu.Lock()
		case <-ctx.Done():
			return
		}
	}
	if n.closed || (!heartbeat && time.Since(n.mapChecked) < 3*time.Second) {
		n.mu.Unlock()
		return
	}
	pending := make(chan struct{})
	n.mapRequest = pending
	n.mu.Unlock()
	var m netMap
	err := n.call(ctx, "/map", map[string]bool{"startup": !heartbeat}, &m)
	switch {
	case err == nil:
		n.apply(m)
	case errors.Is(err, errNetLogin):
		n.revoked()
	}
	n.mu.Lock()
	if err == nil || ctx.Err() == nil {
		n.mapChecked = time.Now()
	}
	n.mapRequest = nil
	close(pending)
	n.mu.Unlock()
}

// Tickets and maps authenticate the same node. Either can reveal a
// revocation first, including a cloud computer switching to gateway mode.
func (n *pacNet) revoked() {
	n.closeLinks()
	n.mu.Lock()
	n.peers, n.ice, n.state = nil, nil, "NeedsLogin"
	n.mu.Unlock()
}

func (n *pacNet) Close() error {
	n.closeLinks()
	n.stop()
	n.mu.Lock()
	listeners := n.listeners
	n.listeners = make(map[int]*netListener)
	n.mu.Unlock()
	for _, l := range listeners {
		l.shut()
	}
	n.done.Wait()
	return nil
}

func (n *pacNet) find(host string) (netPeer, bool) {
	h := strings.ToLower(strings.TrimSuffix(host, "."))
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.closed {
		return netPeer{}, false
	}
	for _, p := range n.peers {
		if p.Hostname == h || p.IP == h || p.Hostname == strings.SplitN(h, ".", 2)[0] {
			return p, true
		}
	}
	return netPeer{}, false
}

func (n *pacNet) ticket(ctx context.Context, body any) ([]byte, error) {
	n.mu.Lock()
	closed := n.closed
	n.mu.Unlock()
	if closed {
		return nil, net.ErrClosed
	}
	data, err := n.post(ctx, "/ticket", body)
	if err != nil {
		if errors.Is(err, errNetLogin) {
			n.revoked()
		}
		return nil, err
	}
	var t struct {
		URL string `json:"url"`
	}
	if json.Unmarshal(data, &t) == nil && t.URL != "" {
		n.mu.Lock()
		n.relayURL = t.URL
		n.mu.Unlock()
	}
	return data, nil
}

// ErrScreenRTCRevoked also covers permanent refusals. Never surface a response
// body, node credential or renewal handle in a diagnostic message.
var ErrScreenRTCRevoked = errors.New("screen RTC authorization ended")

// ScreenRTC binds one authenticated device connection to its own issuer. The
// direct ticket is consumed on the first attempt. Only this node keeps the
// renewal handle, and only for the lifetime of the private command pipe.
func (node *Node) ScreenRTC(ip, ticket string, renewable bool) func(context.Context) ([]byte, error) {
	denied := func(context.Context) ([]byte, error) { return nil, ErrScreenRTCRevoked }
	n, ok := node.backend.(*pacNet)
	if !ok || !accountAddress(ip) || ticket == "" || len(ticket) > 4096 {
		return denied
	}
	n.mu.Lock()
	var from netPeer
	for _, p := range n.peers {
		if p.IP == ip {
			from = p
			break
		}
	}
	self := n.self
	allowed := n.secret != "" && n.acceptsScreenLocked(from)
	n.mu.Unlock()
	if !allowed {
		return denied
	}
	current := func() bool {
		n.mu.Lock()
		defer n.mu.Unlock()
		return self.ID == n.self.ID && self.IP == n.self.IP && self.Hostname == n.self.Hostname &&
			n.secret != "" && n.acceptsScreenLocked(from)
	}
	var mu sync.Mutex
	var renewal string
	var room [4]string
	return func(ctx context.Context) ([]byte, error) {
		mu.Lock()
		defer mu.Unlock()
		revoke := func() ([]byte, error) {
			ticket, renewal = "", ""
			return nil, ErrScreenRTCRevoked
		}
		if ctx.Err() != nil || !current() {
			return revoke()
		}
		body := make(map[string]any, 2)
		switch {
		case ticket != "":
			body["ticket"], ticket = ticket, ""
			if renewable {
				body["renewable"] = true
			}
		case renewal != "":
			body["renewal"] = renewal
		default:
			return revoke()
		}
		// Keep enough time for both private IPC hops to deliver a retryable
		// failure instead of mistaking a network timeout for a closed session.
		attempt, cancel := context.WithTimeout(ctx, 7*time.Second)
		defer cancel()
		data, err := n.postWithReader(attempt, "/screen-rtc", body, func(_ context.Context, r io.Reader) ([]byte, error) {
			return io.ReadAll(io.LimitReader(r, (32<<10)+1))
		})
		defer clear(data)
		if errors.Is(err, errNetLogin) {
			n.revoked()
		}
		var refusal *netRefusal
		if !current() || errors.As(err, &refusal) || errors.Is(err, errNetLogin) {
			return revoke()
		}
		if err != nil || ctx.Err() != nil {
			// The issuer keeps its handle on timeouts, HTTP 429 and server errors.
			return nil, errors.New("screen RTC temporarily unavailable")
		}
		// Decode into a whitelist so extra fields can never enter another
		// process. Older control planes may only return the initial pair.
		var response struct {
			Pair      []wire.RTCTicket `json:"pair"`
			ExpiresAt int64            `json:"expiresAt"`
			Renewal   string           `json:"renewal"`
		}
		if len(data) > 32<<10 || json.Unmarshal(data, &response) != nil || len(response.Pair) != 2 || response.ExpiresAt <= time.Now().UnixMilli() {
			return revoke()
		}
		if response.Renewal != "" {
			decoded, err := hex.DecodeString(response.Renewal)
			if !renewable || err != nil || len(decoded) != 32 || strings.ToLower(response.Renewal) != response.Renewal {
				return revoke()
			}
		}
		p, v := response.Pair[0], response.Pair[1]
		if !p.Valid() || !v.Valid() || p.Role != "publish" || v.Role != "subscribe" || p.UID != v.Peer || p.Peer != v.UID ||
			p.AppID != v.AppID || p.Room != v.Room || p.Token == v.Token || p.InputOnly || v.InputOnly {
			return revoke()
		}
		scope := [4]string{p.AppID, p.Room, p.UID, v.UID}
		if renewal != "" && (response.Renewal != renewal || scope != room) {
			return revoke()
		}
		renewal, room = response.Renewal, scope
		return json.Marshal(struct {
			Pair      []wire.RTCTicket `json:"pair"`
			ExpiresAt int64            `json:"expiresAt"`
			Renewable bool             `json:"renewable,omitempty"`
		}{response.Pair, response.ExpiresAt, renewal != ""})
	}
}

// Dial 优先复用允许的点对点路径。除屏幕端口外，直连不可用时向控制面要票走中继。
func (n *pacNet) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	host, portText, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 || !strings.HasPrefix(network, "tcp") {
		return nil, fmt.Errorf("pacnet: cannot dial %s %s", network, addr)
	}
	if name, ok := strings.CutPrefix(host, "_direct."); ok {
		name, ok = strings.CutSuffix(name, ".pac")
		if port != 22 || !ok || name == "" {
			return nil, errors.New("pacnet: invalid direct destination")
		}
		return n.dialDirectSSH(ctx, name)
	}
	// The local SOCKS caller selects this route for one screen dial only.
	// Never resolve the synthetic name, forward it, or treat it as an SSH alias.
	ip, turn := strings.CutPrefix(host, "_screen-turn.")
	if turn {
		ip, ok := strings.CutSuffix(ip, ".pac")
		if port != screenPort || !ok || !accountAddress(ip) {
			return nil, errors.New("pacnet: invalid TURN screen destination")
		}
		host = ip
	}
	p, known := n.find(host)
	if !known && port == screenPort {
		n.updateMap(ctx, false)
		p, known = n.find(host)
	}
	if !known && port == 22 {
		n.refreshSSH(ctx, "")
		p, known = n.find(host)
	}
	var link *p2pLink
	if known && slices.Contains(p.Ports, port) {
		if turn {
			if p.IP == host {
				link = n.openLink(p, port, false, screenTURN)
			}
		} else {
			link = n.link(p, port)
		}
	}
	if port == 22 && p.Kind == "cloud" && (link != nil || n.sshMode(p) != "") {
		return n.dialCloudSSH(ctx, host, p, link)
	}
	if link != nil && link.wait(ctx, port) {
		if conn := n.direct(ctx, p, port, link, ""); conn != nil {
			return conn, nil
		}
		link = nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if port == screenPort {
		return nil, errors.New("pacnet: direct screen path unavailable")
	}
	return n.dialWithTicket(ctx, host, port, p, ticketPath{link: link})
}

var errNoDirect = errors.New("pacnet: direct path unavailable")

// dialDirectSSH serves _direct.<cloud>.pac:22, which the App uses when this
// device is set to direct connections only. It never asks for a relay ticket and
// refuses a TURN pair. The stream is not resumable: a repair could move it to
// the relay. ICE keeps its pair, so checking it once per dial is enough.
func (n *pacNet) dialDirectSSH(ctx context.Context, host string) (net.Conn, error) {
	p, known := n.find(host)
	if !known {
		n.refreshSSH(ctx, "")
		p, known = n.find(host)
	}
	if !known || p.Kind != "cloud" || !slices.Contains(p.Ports, 22) {
		return nil, errNoDirect
	}
	n.retireTURN(p)
	link := n.link(p, 22)
	if link == nil {
		return nil, errNoDirect
	}
	select {
	case <-link.ready:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if _, pair := link.selectedPair(); pair == nil || link.relayed(pair) || !n.currentSSHPeer(host, p) {
		return nil, errNoDirect
	}
	conn := n.direct(ctx, p, 22, link, "")
	if conn == nil {
		return nil, errNoDirect
	}
	if !n.currentSSHPeer(host, p) {
		conn.Close()
		return nil, errors.New("pacnet: SSH route changed")
	}
	return conn, nil
}

// retireTURN gives a direct-only dial a fresh attempt to punch through. It
// leaves a pair that still carries streams, and tries at most once per cooldown.
func (n *pacNet) retireTURN(p netPeer) {
	n.mu.Lock()
	l := n.links[p.ID]
	n.mu.Unlock()
	if l == nil || time.Since(l.started) < p2pCooldown {
		return
	}
	if _, pair := l.selectedPair(); pair == nil || !l.relayed(pair) {
		return
	}
	n.mu.Lock()
	idle := n.links[p.ID] == l && l.channels.Load() == 0
	if idle {
		delete(n.links, p.ID)
	}
	n.mu.Unlock()
	if idle {
		l.close()
	}
}

// A ticket request or WSS pairing can still be stuck when ICE finishes. Only
// race the cloud SSH transport. The caller sends its SSH handshake on one
// stream, never on both, and never replays an established session.
func (n *pacNet) dialCloudSSH(ctx context.Context, host string, p netPeer, link *p2pLink) (net.Conn, error) {
	mode := n.sshMode(p)
	if link == nil {
		c, err := n.dialWithTicket(ctx, host, 22, p, ticketPath{mode: mode})
		if err != nil {
			return nil, err
		}
		if ctx.Err() != nil || !n.currentSSHPeer(host, p) {
			c.Close()
			return nil, sshstream.ErrRefused
		}
		return n.adoptSSH(host, p, c)
	}
	delay := p2pHeadStart
	if link.up() == nil {
		delay -= time.Since(link.started)
	}
	conn, err := raceSSH(ctx, delay, func(ctx context.Context) net.Conn {
		select {
		case <-ctx.Done():
		case <-link.ready:
			if n.currentSSHPeer(host, p) {
				return n.direct(ctx, p, 22, link, mode)
			}
		}
		return nil
	}, func(ctx context.Context) (net.Conn, error) {
		if !n.currentSSHPeer(host, p) {
			return nil, errors.New("pacnet: SSH route changed")
		}
		return n.dialWithTicket(ctx, host, 22, p, ticketPath{mode: mode})
	})
	if err != nil {
		return nil, err
	}
	// A map refresh can remove a port without removing the entire peer.
	if ctx.Err() != nil || !n.currentSSHPeer(host, p) {
		conn.Close()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("pacnet: SSH route changed")
	}
	return n.adoptSSH(host, p, conn)
}

func (n *pacNet) currentSSHPeer(host string, peer netPeer) bool {
	current, ok := n.find(host)
	return ok && current.ID == peer.ID && current.IP == peer.IP && current.Kind == "cloud" &&
		current.usage == peer.usage && slices.Contains(current.Ports, 22)
}

func raceSSH(ctx context.Context, delay time.Duration, direct func(context.Context) net.Conn, viaRelay func(context.Context) (net.Conn, error)) (net.Conn, error) {
	return chooseSSH(ctx, delay, false, direct, viaRelay)
}

// A failed direct channel gives WSS the head start. Otherwise start with ICE.
// Only an offer races: the winning path alone receives SSH or a resume ID.
func chooseSSH(ctx context.Context, delay time.Duration, relayFirst bool, direct func(context.Context) net.Conn, viaRelay func(context.Context) (net.Conn, error)) (net.Conn, error) {
	attempt, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		conn net.Conn
		err  error
	}
	results := make(chan result)
	start := func(relayPath bool) {
		go func() {
			var r result
			if relayPath {
				r.conn, r.err = viaRelay(attempt)
				if r.conn == nil && r.err == nil {
					r.err = io.EOF
				}
			} else {
				r.conn = direct(attempt)
			}
			select {
			case results <- r:
			case <-attempt.Done():
				if r.conn != nil {
					r.conn.Close()
				}
			}
		}()
	}
	start(relayFirst)
	timer := time.NewTimer(delay)
	defer timer.Stop()
	fallback := timer.C
	var failed error
	var directDone bool
	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case r := <-results:
			if r.conn != nil {
				return r.conn, r.err
			}
			if r.err != nil {
				failed = r.err
				if directDone || stopSSHRecovery(failed) {
					return nil, failed
				}
				if !relayFirst {
					// An unavailable relay can fail before an already-authorized
					// ICE path opens. Never wait on policy or ambiguous closes.
					if !errors.Is(failed, relay.ErrServer) && !relay.IsDialFailure(failed) {
						return nil, failed
					}
					timer.Reset(p2pHeadStart)
					fallback = timer.C
					continue
				}
			} else {
				directDone = true
			}
		case <-fallback:
			if failed != nil {
				return nil, failed
			}
		}
		if failed != nil && directDone {
			return nil, failed
		}
		if fallback != nil {
			fallback = nil
			start(!relayFirst)
		}
	}
}

type relayRepairTransport interface {
	WithRelayOpening(context.Context) context.Context
	WithRelayRepair(context.Context, sshstream.Attempt) context.Context
}

type ticketPath struct {
	link   *p2pLink
	mode   string
	resume sshstream.Attempt
}

func (n *pacNet) dialWithTicket(ctx context.Context, host string, port int, p netPeer, path ticketPath) (net.Conn, error) {
	link, mode := path.link, path.mode
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	body := map[string]any{"target": host, "port": port}
	if mode != "" {
		body["sshStream"] = mode
	}
	// A stalled ACK can be the first sign of an outage. Don't spend the
	// repair waiting on the old HTTP/2 path if the wire subsequently
	// closes. Keep reuse for promotions, standby and subsequent retries.
	repair := mode == sshstream.Resume && !path.resume.Prepare && !path.resume.Promote
	if runtime.GOOS == "ios" && repair {
		if path.resume.Failures == 0 && !path.resume.Unconfirmed {
			n.http.CloseIdleConnections()
		}
		ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
			GotFirstResponseByte: path.resume.ResponseStarted,
		})
	}
	var data []byte
	var err error
	if runtime.GOOS == "ios" && mode == sshstream.Open && port == 22 {
		data, err = n.mobileOpeningTicket(ctx, host, p, body)
	} else {
		data, err = n.ticket(ctx, body)
	}
	if err != nil {
		var refused *netRefusal
		if errors.As(err, &refused) && refused.status == http.StatusForbidden && mode != sshstream.Resume {
			// 名单可能是旧的：对端刚加入，或者刚被移走。
			return nil, fmt.Errorf("pacnet: %s is not reachable from this node", addr)
		}
		return nil, err
	}
	if port == 22 && p.Kind == "cloud" && !n.currentSSHPeer(host, p) {
		return nil, errors.New("pacnet: SSH route changed")
	}
	// ICE kept running while we fetched a relay ticket. Use the newly
	// established path before spending another round trip on WebSocket setup.
	if link != nil {
		if conn := n.direct(ctx, p, port, link, ""); conn != nil {
			return conn, nil
		}
	}
	if mode == sshstream.Resume && sshTicketMode(data, mode) == "" {
		return nil, sshstream.ErrRefused
	}
	if runtime.GOOS == "ios" && port == 22 {
		if tr, ok := n.http.Transport.(relayRepairTransport); ok {
			switch {
			case repair:
				ctx = tr.WithRelayRepair(ctx, path.resume)
			case mode == sshstream.Open:
				ctx = tr.WithRelayOpening(ctx)
			}
		}
	}
	conn, err := n.relay.Dial(ctx, data)
	if err != nil {
		return nil, fmt.Errorf("pacnet: dial %s: %w", addr, err)
	}
	n.dialedRelay.Add(1)
	n.mu.Lock()
	local := n.self.IP
	n.mu.Unlock()
	if p.ID == "" {
		p, _ = n.find(host)
	}
	remote := host
	if p.ID != "" {
		remote = p.IP
	}
	c := &netConn{Conn: conn, local: tcpAddr(local, n.ephemeral()), remote: tcpAddr(remote, port), usage: p.usage}
	if port == 22 && p.usage != nil && !path.resume.Prepare {
		c.onRelay()
	}
	if mode == sshstream.Resume {
		return path.resume.ReadRelayResume(ctx, c)
	}
	return sshstream.ReadOffer(ctx, c, sshTicketMode(data, mode), false)
}

func (n *pacNet) ephemeral() int { return 1024 + int(n.sequence.Add(1)%60000) }

func tcpAddr(ip string, port int) net.Addr {
	return &net.TCPAddr{IP: net.ParseIP(ip), Port: port}
}

type netConn struct {
	net.Conn
	local, remote net.Addr
	usage         *peerUsage
	closed        func()
	once          sync.Once
}

func (c *netConn) onRelay() {
	c.usage.relaySSH.Add(1)
	c.closed = func() { c.usage.relaySSH.Add(-1) }
}

func (c *netConn) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if c.usage != nil {
		c.usage.rx.Add(int64(n))
	}
	return n, err
}

func (c *netConn) Write(b []byte) (int, error) {
	n, err := c.Conn.Write(b)
	if c.usage != nil {
		c.usage.tx.Add(int64(n))
	}
	return n, err
}

func (c *netConn) LocalAddr() net.Addr  { return c.local }
func (c *netConn) RemoteAddr() net.Addr { return c.remote }
func (c *netConn) Close() error {
	c.once.Do(func() {
		if c.closed != nil {
			c.closed()
		}
	})
	return c.Conn.Close()
}

type netListener struct {
	n      *pacNet
	port   int
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func (l *netListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *netListener) shut() { l.once.Do(func() { close(l.closed) }) }

func (l *netListener) Close() error {
	l.n.mu.Lock()
	if l.n.listeners[l.port] == l {
		delete(l.n.listeners, l.port)
		l.n.pruneSSHLocked()
	}
	l.n.mu.Unlock()
	l.shut()
	return nil
}

func (l *netListener) Addr() net.Addr {
	l.n.mu.Lock()
	defer l.n.mu.Unlock()
	return tcpAddr(l.n.self.IP, l.port)
}

// Listen 在私网端口上监听。第一次监听时开始在中继上挂待命连接。
func (n *pacNet) Listen(network, addr string) (net.Listener, error) {
	_, portText, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 || !strings.HasPrefix(network, "tcp") {
		return nil, fmt.Errorf("pacnet: cannot listen on %s %s", network, addr)
	}
	l := &netListener{n: n, port: port, conns: make(chan net.Conn), closed: make(chan struct{})}
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.closed {
		return nil, net.ErrClosed
	}
	if n.listeners[port] != nil {
		return nil, fmt.Errorf("pacnet: port %d is already in use", port)
	}
	n.listeners[port] = l
	if n.relayDone == nil {
		run, cancel := context.WithCancel(context.Background())
		n.relayDone = run.Done()
		stop := n.stop
		n.stop = func() { cancel(); stop() }
		n.done.Go(func() {
			n.relay.Stand(run, func(ctx context.Context) ([]byte, error) { return n.ticket(ctx, map[string]bool{"listen": true}) }, n.incoming, n.servingSSH)
		})
	}
	return l, nil
}

// incoming 接住一条配对好的连接。preface 是中继转述的控制面的话：对端要哪个端口、它是谁。
func (n *pacNet) incoming(conn net.Conn, preface string) {
	var meta struct {
		Port        int         `json:"port"`
		From        netPeer     `json:"from"`
		Trickle     bool        `json:"trickle"`
		ScreenRoute screenRoute `json:"screenRoute"`
		SSHStream   string      `json:"sshStream"`
	}
	if json.Unmarshal([]byte(preface), &meta) != nil || meta.Port == screenPort || meta.From.IP == "" || net.ParseIP(meta.From.IP) == nil {
		conn.Close()
		return
	}
	if meta.Port == 0 {
		// 不是服务：对端想协商一条点对点路径。
		n.signalled(conn, meta.From, meta.Trickle, meta.ScreenRoute)
		return
	}
	if meta.Port == 22 && n.incomingSSH(conn, meta.From, meta.SSHStream, false) {
		return
	}
	n.mu.Lock()
	l := n.listeners[meta.Port]
	local := n.self.IP
	remote := tcpAddr(meta.From.IP, n.ephemeral())
	for n.callers[remote.String()].Name != "" {
		remote = tcpAddr(meta.From.IP, n.ephemeral())
	}
	if l != nil {
		n.callers[remote.String()] = meta.From.peer()
	}
	n.mu.Unlock()
	if l == nil {
		conn.Close()
		return
	}
	released := make(chan struct{})
	wrapped := &netConn{Conn: conn, local: tcpAddr(local, meta.Port), remote: remote, closed: func() {
		n.mu.Lock()
		delete(n.callers, remote.String())
		n.mu.Unlock()
		close(released)
	}}
	select {
	case l.conns <- wrapped:
		n.waitRelayRelease(wrapped, released)
	case <-l.closed:
		wrapped.Close()
	case <-time.After(10 * time.Second):
		wrapped.Close()
	}
}

// Stand waits for each paired handler. An accepted stream can outlive its
// listener, but must not keep the whole node waiting for an idle peer on exit.
func (n *pacNet) waitRelayRelease(conn net.Conn, released <-chan struct{}) {
	select {
	case <-released:
	case <-n.relayDone:
		conn.Close()
	}
}

// ClassifyPeer 按连进来的地址认对端：先看这条连接配对时控制面说的是谁，再按名单里的地址。
func (n *pacNet) ClassifyPeer(_ context.Context, remote string) Peer {
	n.mu.Lock()
	defer n.mu.Unlock()
	if p, ok := n.callers[remote]; ok {
		return p
	}
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	for _, p := range n.peers {
		if p.IP == host {
			return p.peer()
		}
	}
	return Peer{Kind: PeerOther, Name: remote}
}

func (n *pacNet) path(p netPeer) PeerPath {
	pp := PeerPath{Host: p.Hostname, IP: p.IP, Online: p.Online, Path: "unknown", OS: p.OS}
	if p.Online {
		pp.Path, pp.Relay = "relay", "cloudflare"
	}
	if p.Kind == "device" {
		pp.Mine = true
	} else if p.Tag != "" {
		pp.Tags = []string{p.Tag}
	}
	return pp
}

// reached 是 path 加上点对点的实际情况（直连，或经 TURN）。
func (n *pacNet) reached(p netPeer) (PeerPath, bool) {
	n.mu.Lock()
	pp := n.path(p)
	n.mu.Unlock()
	if p.usage != nil {
		pp.RxBytes, pp.TxBytes = p.usage.rx.Load(), p.usage.tx.Load()
		// Count the live SSH wire, including while a replacement is opening.
		if p.usage.relaySSH.Load() > 0 {
			pp.Path, pp.Relay = "relay", "cloudflare"
			return pp, false
		}
	}
	return pp, n.directPath(p.ID, &pp)
}

func (n *pacNet) Status(context.Context) (*NodeStatus, error) {
	n.mu.Lock()
	out := &NodeStatus{BackendState: n.state, Hostname: n.self.Hostname}
	if n.self.IP != "" {
		out.IPs = []string{n.self.IP}
	}
	peers := n.peers
	// A second SSH session makes the hint ambiguous. Do not expose stream
	// identifiers or let a different forward delay a new login.
	var recovering map[*peerUsage]int64
	for _, b := range n.sessions {
		if b.listener != nil || b.peer.usage == nil {
			continue
		}
		if recovering == nil {
			recovering = make(map[*peerUsage]int64)
		}
		if _, exists := recovering[b.peer.usage]; exists {
			recovering[b.peer.usage] = 0
		} else {
			recovering[b.peer.usage] = b.stream.RecoveryRemaining().Milliseconds()
		}
	}
	n.mu.Unlock()
	for _, p := range peers {
		pp, _ := n.reached(p)
		pp.SSHRecoveryMs = recovering[p.usage]
		out.Peers = append(out.Peers, pp)
	}
	return out, nil
}

// Path 返回到 host 的路径。ping 为真时量一次到中继的往返时间：对端那一段量不到，
// 所以这是下限，不是端到端的延迟。
func (n *pacNet) Path(ctx context.Context, host string, ping bool) PeerPath {
	p, ok := n.find(host)
	if !ok {
		// 名单半分钟才取一次；对端可能刚加入。
		n.updateMap(ctx, false)
		p, ok = n.find(host)
	}
	if !ok {
		return PeerPath{Host: host, Path: "unknown", Error: fmt.Sprintf("peer %q not found in the network", host)}
	}
	pp, direct := n.reached(p)
	if direct || !ping {
		return pp
	}
	n.mu.Lock()
	u, err := url.Parse(n.relayURL)
	if err != nil || u.Scheme != "wss" || u.Host == "" {
		n.mu.Unlock()
		return pp
	}
	probe := n.probe
	if probe == nil || probe.host != u.Host || time.Since(probe.start) >= 10*time.Second {
		probe = &relayProbe{host: u.Host, start: time.Now(), ready: make(chan struct{})}
		n.probe = probe
		n.mu.Unlock()
		probe.rtt, probe.err = probeRelay(ctx, n.http, u.Host)
		if probe.err != nil {
			n.mu.Lock()
			if n.probe == probe {
				n.probe = nil
			}
			n.mu.Unlock()
		}
		close(probe.ready)
	} else {
		n.mu.Unlock()
		select {
		case <-probe.ready:
		case <-ctx.Done():
			pp.Error = ctx.Err().Error()
			return pp
		}
	}
	if probe.err != nil {
		pp.Error = probe.err.Error()
	} else {
		pp.LatencyMs = float64(probe.rtt.Microseconds()) / 1000
	}
	return pp
}

type relayProbe struct {
	host  string
	start time.Time
	ready chan struct{}
	rtt   time.Duration
	err   error
}

func probeRelay(ctx context.Context, h *http.Client, host string) (time.Duration, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	// GotConn fires after TCP/TLS setup, so the first request already
	// measures the edge round trip without a separate warm-up request.
	var since atomic.Pointer[time.Time]
	mark := func() { now := time.Now(); since.Store(&now) }
	mark()
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { mark() }})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+host+"/healthz", nil)
	if err != nil {
		return 0, err
	}
	res, err := h.Do(req)
	if err != nil {
		return 0, err
	}
	took := time.Since(*since.Load())
	defer res.Body.Close()
	if _, err := io.Copy(io.Discard, io.LimitReader(res.Body, 64)); err != nil {
		return 0, err
	}
	if res.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("relay health: HTTP %d", res.StatusCode)
	}
	return took, nil
}
