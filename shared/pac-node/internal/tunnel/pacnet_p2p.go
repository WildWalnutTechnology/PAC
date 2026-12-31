package tunnel

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/datachannel"
	"github.com/pion/ice/v4"
	"github.com/pion/transport/v3"
	"github.com/pion/transport/v3/stdnet"
	"github.com/pion/webrtc/v4"

	"github.com/wuzihuang/pac/pac-node/internal/sshstream"
)

// 点对点：两个节点之间一条 WebRTC 连接（UDP，打洞用 Cloudflare 的 STUN，打不通时走它的 TURN），
// 上面每条数据通道就是一条到对端某个端口的连接。画面和大流量因此不必经过中继。
//
// 协商点对点用的 SDP 和 ICE 候选经中继上一条端口 0 的连接传，对端是谁仍由控制面
// 在配对时说。点对点没建起来时，除屏幕端口外可走中继。点对点连接上不再向控制面
// 要票，所以被连的一方自己按名单里的 accepts 检查对端能不能开这个端口。
//
// 开了隐私网关的云电脑不在这张网里，谈不上点对点。

type iceServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// p2pLoopback 限定到本机回环地址；p2pRelayOnly 只用 TURN 的候选地址。都只在测试里开。
var p2pLoopback, p2pRelayOnly = false, false

const (
	p2pChunk     = 16 << 10
	p2pHighWater = 4 << 20
	p2pLowWater  = 1 << 20
	p2pCooldown  = 30 * time.Second
	p2pHeadStart = 350 * time.Millisecond
	// SOCKS allows five seconds per dial, including the channel ACK.
	channelOpenWait  = 1500 * time.Millisecond
	screenHeadStart  = 5*time.Second - channelOpenWait
	screenRetryDelay = time.Second
	screenP2PWait    = 2 * time.Second
	unclaimedLinkTTL = 30 * time.Second
)

type screenRoute string

const (
	screenNormal screenRoute = "normal"
	screenTURN   screenRoute = "turn"
)

// The ordinary pair is shared with other device services. A forced TURN
// session uses its own ICE pair so a mode change cannot evict an active one.
// Account node IDs are decimal. Neither key is sent as a network identity.
func (route screenRoute) key(peerID string) string {
	if route == screenTURN {
		return "screen-turn:" + peerID
	}
	return peerID
}

type p2pLink struct {
	peerID  string
	route   screenRoute
	ctx     context.Context
	cancel  context.CancelFunc
	started time.Time
	// Protected by pacNet.mu. Both directions share the same peer connection.
	unclaimedUntil  time.Time
	deviceChannels  int
	canExpireTURN   bool
	usedTURN        bool
	remoteScreenRun string
	checkingRestart bool
	// Immutable. A single ICE pair can carry many successive screen sessions.
	screenRun   string
	previousRun string
	// Atomic: pruning an SSH session closes its stream with pacNet.mu held.
	channels atomic.Int32

	mu      sync.Mutex
	pc      *webrtc.PeerConnection
	fast    map[*webrtc.PeerConnection]*fastMux
	pending int
	done    bool
	ready   chan struct{}
}

// A pending dial borrows an idle TURN link until its ACK or failure. Keep
// the previous claim separate from the temporary channel count (pacNet.mu).
func (l *p2pLink) idleTURNLocked() bool {
	return l.usedTURN && l.deviceChannels == 0
}

func newP2PLink(id string) *p2pLink {
	ctx, cancel := context.WithCancel(context.Background())
	now := time.Now()
	// Both ends can finish ICE after the caller has moved on to a relay.
	// Keep the path available briefly for another dial, including on TURN.
	return &p2pLink{
		peerID: id, ctx: ctx, cancel: cancel, started: now, ready: make(chan struct{}),
		unclaimedUntil: now.Add(unclaimedLinkTTL),
	}
}

func (l *p2pLink) close() {
	l.cancel()
	l.mu.Lock()
	if !l.done {
		l.done = true
		close(l.ready)
	}
	pc := l.pc
	l.pc = nil
	l.mu.Unlock()
	if pc != nil {
		pc.Close()
	}
}

// SSH shares a head start. Each screen dial gets its own wait window, even
// when the App has already spent part of it on prewarming or a previous dial.
// Timing out one waiter never cancels the underlying ICE negotiation.
func (l *p2pLink) wait(ctx context.Context, port int) bool {
	delay := p2pHeadStart - time.Since(l.started)
	if port == screenPort {
		delay = screenHeadStart
	}
	if delay <= 0 {
		return l.up() != nil
	}
	select {
	case <-l.ready:
		return true
	case <-time.After(delay):
	case <-ctx.Done():
	}
	return false
}

func (l *p2pLink) up() *webrtc.PeerConnection {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.pc
}

// fastFor returns the screen media stream negotiated together with pc. Both
// sides can negotiate at once, and only settle decides which connection stays.
func (l *p2pLink) fastFor(pc *webrtc.PeerConnection) *fastMux {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.fast[pc]
}

func p2pEnabled() bool { return os.Getenv("PAC_NET_P2P") != "off" }

// Start only the shared WebRTC negotiation while the App checks permissions.
// Dial still rechecks the peer and port before opening any data stream.
func (n *pacNet) prepareScreen(ip string, route screenRoute) {
	if net.ParseIP(ip).To4() == nil {
		return
	}
	p, ok := n.find(ip)
	if !ok || p.IP != ip || p.Kind != "device" || !p.Online || !slices.Contains(p.Ports, screenPort) {
		return
	}
	n.openLink(p, 0, false, route)
}

// offers 决定一对节点里谁出 offer：ID 小的那个。两边同时发起时不会各建一条。
func offers(self, peer string) bool {
	a, errA := strconv.ParseUint(self, 10, 64)
	b, errB := strconv.ParseUint(peer, 10, 64)
	if errA != nil || errB != nil {
		return self < peer
	}
	return a < b
}

// turnURL classifies a TURN URL by transport, with a lower rank preferred.
func turnURL(url string) (udp bool, rank int, ok bool) {
	scheme, rest, _ := strings.Cut(url, ":")
	if scheme != "turn" && scheme != "turns" {
		return false, 0, false
	}
	hostPort, query, _ := strings.Cut(rest, "?")
	transport, port := "udp", "3478"
	if scheme == "turns" {
		transport, port = "tcp", "5349"
	}
	for _, param := range strings.Split(query, "&") {
		if value, found := strings.CutPrefix(param, "transport="); found {
			transport = strings.ToLower(value)
		}
	}
	if i := strings.LastIndexByte(hostPort, ':'); i >= 0 && !strings.HasSuffix(hostPort, "]") {
		port = hostPort[i+1:]
	}
	switch {
	case transport == "udp" && scheme == "turn" && port == "3478":
		return true, 0, true
	case transport == "udp":
		return true, 1, true
	case scheme == "turns" && port == "443":
		return false, 0, true
	case scheme == "turns":
		return false, 1, true
	case port == "443":
		return false, 2, true
	}
	return false, 3, true
}

// trimTURN keeps one UDP TURN URL and one over TCP, preferably TLS on 443.
// Each URL is an allocation, and pion's TURN client stops the ICE agent's
// checks for a CreatePermission round trip per allocation and peer address.
// Cloudflare refuses private addresses, so those round trips repeat on every
// check. With all six of its URLs, a pair that only meets over TURN took longer
// than negotiate allows. These two still reach networks that block UDP or plain
// TCP.
func trimTURN(servers []iceServer) []iceServer {
	if servers == nil {
		return nil
	}
	type pick struct{ server, url, rank int }
	var best [2]*pick
	for si, s := range servers {
		for ui, url := range s.URLs {
			udp, rank, ok := turnURL(url)
			if !ok {
				continue
			}
			slot := 0
			if udp {
				slot = 1
			}
			if best[slot] == nil || rank < best[slot].rank {
				best[slot] = &pick{si, ui, rank}
			}
		}
	}
	chosen := func(si, ui int) bool {
		for _, p := range best {
			if p != nil && p.server == si && p.url == ui {
				return true
			}
		}
		return false
	}
	trimmed := make([]iceServer, 0, len(servers))
	for si, s := range servers {
		var urls []string
		for ui, url := range s.URLs {
			if _, _, ok := turnURL(url); !ok || chosen(si, ui) {
				urls = append(urls, url)
			}
		}
		if len(urls) > 0 {
			trimmed = append(trimmed, iceServer{URLs: urls, Username: s.Username, Credential: s.Credential})
		}
	}
	return trimmed
}

// These are transport hints only. A newly enrolled phone missing from our
// map uses the defaults. The incoming channel still checks the live ACL.
func (n *pacNet) peerServicesLocked(peerID string, route screenRoute) (screen, ssh, mobileViewer bool) {
	for _, p := range n.peers {
		if p.ID != peerID {
			continue
		}
		incomingScreen := n.self.Kind == "device" && n.listeners[screenPort] != nil &&
			p.Kind == "device" && slices.Contains(p.Accepts, screenPort)
		// A desktop viewer can start a screen connection without exposing its own screen.
		screen = slices.Contains(p.Ports, screenPort) || (incomingScreen && route == screenNormal)
		ssh = slices.Contains(p.Ports, 22) || slices.Contains(p.Accepts, 22)
		mobileViewer = incomingScreen && p.OS == "ios"
		return screen, ssh, mobileViewer
	}
	return false, false, false
}

func (n *pacNet) newPeerConnection(peerID string, route screenRoute) (*webrtc.PeerConnection, bool, error) {
	n.mu.Lock()
	servers := trimTURN(n.ice)
	low := n.udpPort
	screenPeer, sshPeer, mobileViewer := n.peerServicesLocked(peerID, route)
	keepalive := 2 * time.Second
	if sshPeer && !screenPeer && n.sshStreams {
		// Revalidate an interrupted pair promptly while SSH is on the
		// relay. Do not shorten disconnect/failure thresholds on weak links.
		keepalive = 500 * time.Millisecond
	}
	n.mu.Unlock()
	var se webrtc.SettingEngine
	var network transport.Net
	// 只管设备间远控。到云电脑的连接跨境，代理的线路常常更好，仍按系统路由走。
	if (screenPeer || mobileViewer) && !p2pLoopback && physicalUDPEnabled(filepath.Dir(n.file)) {
		if physical, name := newPhysicalNet(); physical != nil {
			network = physical
			n.logf("pacnet: remote screen UDP uses %s instead of the proxy TUN", name)
		}
	}
	if network == nil {
		std, err := stdnet.NewNet()
		if err != nil {
			return nil, false, err
		}
		network = std
	}
	se.SetNet(iceNet{network})
	se.DetachDataChannels()
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	se.SetICETimeouts(6*time.Second, 20*time.Second, keepalive)
	if screenPeer || route != "" {
		se.SetSrflxAcceptanceMinWait(200 * time.Millisecond)
		se.SetPrflxAcceptanceMinWait(350 * time.Millisecond)
		// Only newly requested screen pairs change their nomination policy.
		// Keep the remaining budget for DTLS and the screen channel.
		switch route {
		case screenNormal:
			se.SetRelayAcceptanceMinWait(screenP2PWait)
		case screenTURN:
			se.SetRelayAcceptanceMinWait(0)
		default:
			se.SetRelayAcceptanceMinWait(time.Second)
		}
	} else if sshPeer {
		// A connectivity check can arrive before an older peer's candidate.
		// Allow a working NAT path within the SSH head start. Keep TURN last.
		se.SetSrflxAcceptanceMinWait(200 * time.Millisecond)
		se.SetPrflxAcceptanceMinWait(250 * time.Millisecond)
		// Repair a short burst of lost packets in one fast retransmit round.
		// All SSH forwards share the ordered stream behind that gap.
		se.SetSCTPFastRtxWnd(4 * 1200)
		// Pion grows its window only while data waits, so one loss would add
		// several round trips to every later screenshot. Below this floor
		// sshSendWindow, which measures the path, bounds what SSH has in
		// flight. iOS retransmits too eagerly for it (see SetSCTPRTOMax).
		if runtime.GOOS != "ios" {
			se.SetSCTPMinCwnd(sshBurstWindow / 2)
		}
	}
	if mobileViewer {
		// Reduce the number of round trips needed for the first keyframe.
		// Pion also applies this floor after loss, so keep it well below a
		// typical keyframe and let paint acknowledgments pace the stream.
		se.SetSCTPMinCwnd(10 * 1200)
	}
	if mobileViewer || runtime.GOOS == "ios" && sshPeer {
		// Bound the wait for a missing tail packet. A small SSH request or
		// the last screen update may be the only data left in flight.
		se.SetSCTPRTOMax(600 * time.Millisecond)
	}
	se.SetIncludeLoopbackCandidate(p2pLoopback)
	if p2pLoopback {
		se.SetIPFilter(net.IP.IsLoopback)
		se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	}
	if low != 0 {
		// 云电脑用固定的一小段 UDP 端口，服务商的防火墙可以只放行它。
		_ = se.SetEphemeralUDPPortRange(low, low+99)
	}
	cfg := webrtc.Configuration{}
	if p2pRelayOnly || route == screenTURN {
		cfg.ICETransportPolicy = webrtc.ICETransportPolicyRelay
	}
	var stunURL string
	stunCount := 0
	for _, s := range servers {
		if p2pLoopback && (len(s.URLs) != 1 ||
			(!strings.HasPrefix(s.URLs[0], "stun:127.0.0.1:") && !strings.HasPrefix(s.URLs[0], "turn:127.0.0.1:"))) {
			continue
		}
		if len(s.URLs) > 0 {
			cfg.ICEServers = append(cfg.ICEServers, webrtc.ICEServer{URLs: s.URLs, Username: s.Username, Credential: s.Credential})
			for _, url := range s.URLs {
				if strings.HasPrefix(url, "stun:") {
					stunURL = url
					stunCount++
				}
			}
		}
	}
	// Pion gathers one UDP mapping per STUN URL with a single binding
	// request. A second independent socket survives a lost request or reply
	// without delaying nomination or allocating an extra TURN relay.
	if (screenPeer || runtime.GOOS == "ios" && sshPeer) && cfg.ICETransportPolicy != webrtc.ICETransportPolicyRelay && stunCount == 1 {
		cfg.ICEServers = append(cfg.ICEServers, webrtc.ICEServer{URLs: []string{stunURL}})
	}
	options, err := screenMedia()
	if err != nil {
		return nil, false, err
	}
	pc, err := webrtc.NewAPI(append(options, webrtc.WithSettingEngine(se))...).NewPeerConnection(cfg)
	return pc, screenPeer || sshPeer, err
}

// link 复用或新建连接。端口 0 只发起协商。屏幕必须等对端确认通道才算用上连接。
func (n *pacNet) link(peer netPeer, port int) *p2pLink {
	if port == screenPort {
		return n.openLink(peer, port, false, screenNormal)
	}
	return n.openLink(peer, port, false, "")
}

func (n *pacNet) openLink(peer netPeer, port int, mobileScreen bool, route screenRoute) *p2pLink {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.closed || n.ice == nil || !p2pEnabled() {
		return nil
	}
	if (mobileScreen || route == screenTURN) && (n.self.Kind != "device" || !slices.ContainsFunc(n.peers, func(p netPeer) bool {
		return p.Kind == "device" && p.ID == peer.ID && p.IP == peer.IP && p.Hostname == peer.Hostname &&
			p.Online && slices.Contains(p.Ports, screenPort)
	})) {
		return nil
	}
	// On a new screen opening, try fresh mappings even before the next map
	// refresh. An active or pending stream in either direction prevents this.
	key := route.key(peer.ID)
	previous := n.links[key]
	if previous != nil && (port != 0 || route == screenTURN || !previous.idleTURNLocked()) {
		if (port != 0 || route != "") && !previous.unclaimedUntil.IsZero() {
			// Keep a pending or idle pair through the next ticket lookup and
			// dial. Only an acknowledged channel claims the link permanently.
			previous.unclaimedUntil = time.Now().Add(unclaimedLinkTTL)
		}
		return previous
	}
	// A failed prewarm must not suppress the App's bounded screen attempts
	// for 30s. Coalesce immediate retries on one link, with a short backoff
	// measured from the last failure. Other services keep their full cooldown.
	var retryDelay time.Duration
	if remaining := time.Until(n.cooldown[key]); port != 0 && remaining > 0 {
		if port != screenPort || peer.Kind != "device" || !peer.Online || !slices.Contains(peer.Ports, screenPort) {
			return nil
		}
		retryDelay = remaining - (p2pCooldown - screenRetryDelay)
	}
	if !slices.ContainsFunc(n.peers, func(p netPeer) bool { return p.ID == peer.ID && p.IP == peer.IP }) {
		return nil
	}
	if route == screenTURN && !slices.ContainsFunc(n.ice, func(server iceServer) bool {
		return slices.ContainsFunc(server.URLs, func(url string) bool {
			_, _, ok := turnURL(url)
			return ok
		})
	}) {
		return nil
	}
	delete(n.cooldown, key)
	l := newP2PLink(peer.ID)
	l.route = route
	if mobileScreen {
		l.screenRun = rand.Text()
	}
	l.pending = 1
	n.links[key] = l
	if previous != nil {
		n.done.Go(previous.close)
	}
	n.done.Go(func() {
		if retryDelay > 0 {
			select {
			case <-l.ready:
				// Revoked, or the other end already established this pair.
				n.settle(l, nil)
				return
			case <-time.After(retryDelay):
			}
		}
		n.settle(l, n.reach(l, peer))
	})
	return l
}

// settle 记下一次协商的结果。有一次成了就算成；都没成、也没有还在进行的，才算失败。
func (n *pacNet) settle(l *p2pLink, pc *webrtc.PeerConnection) {
	l.mu.Lock()
	l.pending--
	if pc != nil && !l.done && pc.ConnectionState() == webrtc.PeerConnectionStateConnected {
		l.pc = pc
		l.done = true
		close(l.ready)
		l.mu.Unlock()
		n.directChanged(l, true)
		return
	}
	failed := l.pending == 0 && !l.done
	if failed {
		l.done = true
		close(l.ready)
	}
	l.mu.Unlock()
	if pc != nil {
		pc.Close()
	}
	if failed {
		n.drop(l)
	}
}

// drop 丢掉一条连接；一段时间内不再试，拨号走中继。
func (n *pacNet) drop(l *p2pLink) {
	n.mu.Lock()
	key := l.route.key(l.peerID)
	if n.links[key] == l {
		delete(n.links, key)
		// A peer may reap its idle TURN allocation one map refresh before us.
		if !l.idleTURNLocked() {
			n.cooldown[key] = time.Now().Add(p2pCooldown)
		}
	}
	n.mu.Unlock()
	l.close()
}

// reach 主动去协商：经中继开一条到对端端口 0 的连接，在上面交换 SDP。
func (n *pacNet) reach(l *p2pLink, peer netPeer) *webrtc.PeerConnection {
	pc, err := n.signalPeer(l, peer)
	if runtime.GOOS == "ios" && err != nil {
		if at := mobileSignalAt(err, l.started, time.Now()); !at.IsZero() && n.retryMobileSignal(l, peer, at) {
			pc, err = n.signalPeer(l, peer)
		}
	}
	if err != nil {
		n.logf("pacnet: no direct path to %s: %v", peer.Hostname, err)
	}
	return pc
}

var errNoPeerSDP = errors.New("signaling closed before peer description")

func (n *pacNet) signalPeer(l *p2pLink, peer netPeer) (*webrtc.PeerConnection, error) {
	ctx, cancel := context.WithTimeout(l.ctx, 20*time.Second)
	defer cancel()
	params := map[string]any{"target": peer.IP, "port": 0, "trickle": true}
	if l.route != "" {
		params["screenRoute"] = l.route
	}
	data, err := n.ticket(ctx, params)
	if err != nil {
		if runtime.GOOS == "ios" {
			return nil, mobileSignalError(err)
		}
		return nil, nil
	}
	conn, err := n.relay.Dial(ctx, data)
	if err != nil {
		if runtime.GOOS == "ios" {
			return nil, mobileSignalError(err)
		}
		return nil, nil
	}
	defer conn.Close()
	n.mu.Lock()
	self := n.self.ID
	n.mu.Unlock()
	return n.negotiate(ctx, conn, l, peer.ID, offers(self, peer.ID), false)
}

// A newly enrolled phone can finish ICE before the desktop's next map
// heartbeat. Share the map refresh with signaling, and recheck the normal
// port ACL in accept. Never derive authorization from the signaling preface.
func (n *pacNet) refreshScreen(ctx context.Context, id string) {
	n.mu.Lock()
	unknown := !n.closed && id != "" && n.self.Kind == "device" && n.listeners[screenPort] != nil &&
		!slices.ContainsFunc(n.peers, func(p netPeer) bool { return p.ID == id })
	n.mu.Unlock()
	if unknown {
		probe, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		defer cancel()
		n.updateMap(probe, false)
	}
}

// signalled 接住对端发起的协商（中继上端口 0 的连接）。
func (n *pacNet) signalled(conn net.Conn, from netPeer, trickle bool, route screenRoute) {
	defer conn.Close()
	n.mu.Lock()
	enabled := !n.closed && n.ice != nil && p2pEnabled()
	self := n.self.ID
	if route != "" && ((route != screenNormal && route != screenTURN) ||
		n.self.Kind != "device" || from.Kind != "device" || from.ID == "") {
		n.mu.Unlock()
		return
	}
	key := route.key(from.ID)
	l := n.links[key]
	var retired *p2pLink
	if enabled && l != nil && l.idleTURNLocked() {
		retired, l = l, nil
	}
	// A force-quit can leave a connected-looking mobile peer for 26 seconds.
	// Keep it in place while a new, authenticated signaling socket negotiates.
	if enabled && l != nil && l.remoteScreenRun != "" && l.up() != nil &&
		n.acceptsScreenLocked(from) && !l.checkingRestart {
		l.checkingRestart = true
		previousRun := l.remoteScreenRun
		n.mu.Unlock()
		n.rejoinScreen(conn, from, l, previousRun, offers(self, from.ID), trickle)
		return
	}
	if enabled && l == nil {
		l = newP2PLink(from.ID)
		l.route = route
		n.links[key] = l
		delete(n.cooldown, key)
	}
	if enabled && from.Kind == "device" && from.ID != "" && n.sshStreams && n.self.Kind == "cloud" {
		// Let the map request overlap ICE. Its lifetime belongs to the link,
		// not the signaling socket that closes when ICE succeeds.
		n.done.Go(func() { n.refreshSSH(l.ctx, from.ID) })
	} else if enabled && from.Kind == "device" && n.self.Kind == "device" && n.listeners[screenPort] != nil {
		n.done.Go(func() { n.refreshScreen(l.ctx, from.ID) })
	}
	n.mu.Unlock()
	if retired != nil {
		retired.close()
	}
	if !enabled {
		return
	}
	l.mu.Lock()
	if l.done {
		l.mu.Unlock()
		return
	}
	l.pending++
	l.mu.Unlock()
	ctx, cancel := context.WithTimeout(l.ctx, 20*time.Second)
	defer cancel()
	pc, err := n.negotiate(ctx, conn, l, from.ID, offers(self, from.ID), trickle)
	if err != nil {
		pc = nil
	}
	n.settle(l, pc)
}

type sdpLine struct {
	SDP          *webrtc.SessionDescription `json:"sdp,omitempty"`
	Trickle      bool                       `json:"trickle,omitempty"`
	IdleTURN     bool                       `json:"idleTurn,omitempty"`
	ScreenRun    string                     `json:"screenRun,omitempty"`
	ScreenActive string                     `json:"screenActive,omitempty"`
	Candidate    string                     `json:"candidate,omitempty"`
}

const (
	maxICECandidates = 64
	maxSignalLine    = 64 << 10
)

func writeLine(conn net.Conn, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = conn.Write(append(data, '\n'))
	return err
}

func readLine(r *bufio.Reader, v any) error {
	line, err := r.ReadSlice('\n')
	if err != nil {
		return err
	}
	return json.Unmarshal(line, v)
}

// Read independently of writes so both peers can send their candidates at
// once. At most one capability announcement and one SDP precede the candidates.
func readSignals(conn net.Conn) <-chan sdpLine {
	signals := make(chan sdpLine, maxICECandidates+2)
	go func() {
		defer close(signals)
		r := bufio.NewReaderSize(conn, maxSignalLine)
		gotSDP := false
		for i := range cap(signals) {
			var line sdpLine
			if readLine(r, &line) != nil {
				return
			}
			if gotSDP {
				if line.SDP != nil || line.Candidate == "" || len(line.Candidate) > 1024 {
					return
				}
			} else if line.SDP != nil {
				gotSDP = true
			} else if i > 0 || !line.Trickle {
				return
			}
			signals <- line
		}
	}()
	return signals
}

// Include a ready LAN address in the answer. Otherwise a connectivity check can
// beat its signaling message and turn a host/host pair into a slower peer-reflexive
// nomination. Never wait for a slow interface or for STUN/TURN to finish gathering.
func trickleAnswer(ctx context.Context, hostReady, gathered <-chan struct{}, current func() *webrtc.SessionDescription) (*webrtc.SessionDescription, error) {
	select {
	case <-hostReady:
	case <-gathered:
	case <-time.After(8 * time.Millisecond):
		return nil, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	// On a machine with many interfaces leave room for JSON escaping. The
	// ordinary trickle path still has all candidates, including the first.
	answer := current()
	if answer == nil || len(answer.SDP) > maxSignalLine/2 {
		return nil, nil
	}
	return answer, nil
}

func sdpIncludesCandidate(sdp, candidate string) bool {
	return sdp != "" && strings.Contains(sdp, "\na="+candidate+"\r\n")
}

// Upgrade only when the peer advertises support, via the port-0 ticket or
// signaling itself. An older peer always receives one complete SDP as before.
func (n *pacNet) negotiate(ctx context.Context, conn net.Conn, l *p2pLink, peerID string, offer, trickle bool) (*webrtc.PeerConnection, error) {
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Now()) })
	defer stop()
	pc, includeHost, err := n.newPeerConnection(peerID, l.route)
	if err != nil {
		return nil, err
	}
	connected := make(chan struct{})
	var once sync.Once
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		switch s {
		case webrtc.PeerConnectionStateConnected:
			// settle wakes streams on the first connection. After a short
			// outage the same ICE pair can reconnect without another settle.
			if l.up() == pc {
				n.directChanged(l, true)
			}
			once.Do(func() { close(connected) })
		case webrtc.PeerConnectionStateDisconnected:
			if l.up() == pc {
				n.directChanged(l, false)
			}
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			if l.up() == pc {
				n.drop(l)
			}
		}
	})
	var fast *fastMux
	fail := func(err error) (*webrtc.PeerConnection, error) {
		l.mu.Lock()
		delete(l.fast, pc)
		l.mu.Unlock()
		pc.Close()
		return nil, err
	}
	if n.offersFast(peerID) {
		if fast, err = newFastMux(pc); err != nil {
			return fail(err)
		}
		l.mu.Lock()
		if l.fast == nil {
			l.fast = make(map[*webrtc.PeerConnection]*fastMux)
		}
		l.fast[pc] = fast
		l.mu.Unlock()
	}
	pc.OnDataChannel(func(dc *webrtc.DataChannel) { n.accept(dc, l, fast) })
	signals := readSignals(conn)
	candidates := make(chan string, maxICECandidates)
	var hostReady chan struct{}
	if includeHost && !offer {
		hostReady = make(chan struct{}, 1)
	}
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			raw := c.ToJSON().Candidate
			if runtime.GOOS == "ios" && !mobileCandidate(raw) {
				return
			}
			select {
			case candidates <- raw:
			default:
			}
			if hostReady != nil && c.Typ == webrtc.ICECandidateTypeHost {
				select {
				case hostReady <- struct{}{}:
				default:
				}
			}
		}
	})
	var send <-chan string
	var answerSDP string
	sendSDP := func(desc *webrtc.SessionDescription) error {
		if runtime.GOOS == "ios" && desc != nil {
			filtered := *desc
			filtered.SDP = mobileSDP(desc.SDP)
			desc = &filtered
		}
		return writeLine(conn, sdpLine{SDP: desc, Trickle: true, IdleTURN: true, ScreenRun: l.screenRun, ScreenActive: l.previousRun})
	}
	setRemote := func(line sdpLine) error {
		// Reject a duplicate before the answer, regardless of who offers.
		// Closing signaling after exchanging SDP can cost a full ICE timeout.
		if l.previousRun != "" && (len(line.ScreenRun) != 26 || line.ScreenRun == l.previousRun) ||
			l.screenRun != "" && l.screenRun == line.ScreenActive {
			return errors.New("duplicate screen negotiation")
		}
		// Older peers treat an idle close as a failure and reject another
		// negotiation until the old connection has disappeared.
		if runtime.GOOS == "ios" {
			line.SDP.SDP = mobileSDP(line.SDP.SDP)
		}
		if err := pc.SetRemoteDescription(*line.SDP); err != nil {
			return err
		}
		if fast != nil {
			fast.setRemote(line.SDP.SDP)
		}
		n.mu.Lock()
		if line.IdleTURN {
			l.canExpireTURN = true
		}
		if len(line.ScreenRun) == 26 && n.self.Kind == "device" && l.remoteScreenRun == "" {
			l.remoteScreenRun = line.ScreenRun
		}
		n.mu.Unlock()
		return nil
	}
	local := func(desc webrtc.SessionDescription) error {
		gathered := webrtc.GatheringCompletePromise(pc)
		if err := pc.SetLocalDescription(desc); err != nil {
			return err
		}
		if !trickle {
			var hello <-chan sdpLine
			if offer {
				hello = signals
			}
			select {
			case line, ok := <-hello:
				if !ok {
					return errNoPeerSDP
				}
				if !line.Trickle || line.SDP != nil {
					return errors.New("invalid ICE announcement")
				}
				trickle = true
			case <-gathered:
			case <-time.After(3 * time.Second):
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		if trickle {
			send = candidates
			if hostReady != nil {
				answer, err := trickleAnswer(ctx, hostReady, gathered, pc.LocalDescription)
				if err != nil {
					return err
				}
				if answer != nil {
					answerSDP = answer.SDP
					return sendSDP(answer)
				}
			}
			return sendSDP(&desc)
		}
		return sendSDP(pc.LocalDescription())
	}
	if offer {
		// 一条不承载数据的通道：让 offer 里带上数据通道这一段。
		if _, err := pc.CreateDataChannel("pac", nil); err != nil {
			return fail(err)
		}
		desc, err := pc.CreateOffer(nil)
		if err != nil {
			return fail(err)
		}
		if err := local(desc); err != nil {
			return fail(err)
		}
		// The answerer can start connectivity checks while its SDP travels back.
		// For legacy peers send stays nil and the offer contains all candidates.
		var answer sdpLine
		for answer.SDP == nil {
			select {
			case line, ok := <-signals:
				if !ok {
					return fail(errNoPeerSDP)
				}
				answer = line // An announcement can precede the SDP.
			case candidate := <-send:
				if err := writeLine(conn, sdpLine{Candidate: candidate}); err != nil {
					return fail(err)
				}
			case <-ctx.Done():
				return fail(ctx.Err())
			}
		}
		if err := setRemote(answer); err != nil {
			return fail(err)
		}
	} else {
		if trickle {
			if err := writeLine(conn, sdpLine{Trickle: true}); err != nil {
				return fail(err)
			}
		}
		remote := <-signals
		if remote.SDP == nil {
			return fail(errNoPeerSDP)
		}
		trickle = remote.Trickle
		if err := setRemote(remote); err != nil {
			return fail(err)
		}
		desc, err := pc.CreateAnswer(nil)
		if err != nil {
			return fail(err)
		}
		if err := local(desc); err != nil {
			return fail(err)
		}
	}
	timeout := time.After(12 * time.Second)
	for {
		select {
		case <-connected:
			return pc, nil
		case line, ok := <-signals:
			if !ok {
				// Signaling may close as soon as the other peer connects.
				signals = nil
				continue
			}
			if runtime.GOOS == "ios" && !mobileCandidate(line.Candidate) {
				continue
			}
			_ = pc.AddICECandidate(webrtc.ICECandidateInit{Candidate: line.Candidate})
		case candidate := <-send:
			if sdpIncludesCandidate(answerSDP, candidate) {
				continue
			}
			if writeLine(conn, sdpLine{Candidate: candidate}) != nil {
				send = nil
			}
		case <-ctx.Done():
			return fail(ctx.Err())
		case <-timeout:
			return fail(errors.New("no path found"))
		}
	}
}

// Count the streams on a link. ICE keeps its nominated pair for the lifetime of
// the connection. Give a device pair another chance to punch through after the
// last TURN stream ends.
func (n *pacNet) holdChannelLocked(l *p2pLink, peer netPeer) func() {
	l.channels.Add(1)
	if !l.canExpireTURN || n.self.Kind != "device" || peer.Kind != "device" {
		return func() { l.channels.Add(-1) }
	}
	l.deviceChannels++
	return func() {
		_, pair := l.selectedPair()
		n.mu.Lock()
		defer n.mu.Unlock()
		l.channels.Add(-1)
		l.deviceChannels--
		if l.unclaimedUntil.IsZero() && pair != nil && usesTURN(pair) {
			l.usedTURN = true
		}
		if l.idleTURNLocked() {
			l.unclaimedUntil = time.Now().Add(unclaimedLinkTTL)
		}
	}
}

// direct 在已建立的点对点连接上开一条到 peer 这个端口的通道。
func (n *pacNet) direct(ctx context.Context, peer netPeer, port int, l *p2pLink, mode string) (conn net.Conn) {
	pc := l.up()
	if pc == nil || pc.ConnectionState() != webrtc.PeerConnectionStateConnected || ctx.Err() != nil {
		return nil
	}
	if l.route == screenTURN {
		if _, pair := l.selectedPair(); port != screenPort || pair == nil || !usesTURN(pair) {
			return nil
		}
	}
	// The previous channel may close while we wait for this one's ACK.
	n.mu.Lock()
	if n.links[l.route.key(peer.ID)] != l {
		n.mu.Unlock()
		return nil
	}
	local := n.self.IP
	release := n.holdChannelLocked(l, peer)
	n.mu.Unlock()
	defer func() {
		if conn == nil {
			release()
		}
	}()
	// Leave room for the fallback when a previously usable path has gone
	// silent. The local SOCKS server gives the entire dial five seconds.
	ctx, cancel := context.WithTimeout(ctx, channelOpenWait)
	defer cancel()
	var options *webrtc.DataChannelInit
	if mode != "" {
		protocol := sshChannel + mode
		options = &webrtc.DataChannelInit{Protocol: &protocol}
	}
	fast := l.fastFor(pc)
	fastID := fast.protocol(port)
	if fastID != "" {
		options = &webrtc.DataChannelInit{Protocol: &fastID}
	}
	dc, err := pc.CreateDataChannel("tcp:"+strconv.Itoa(port), options)
	if err != nil {
		return nil
	}
	opened := make(chan datachannel.ReadWriteCloserDeadliner, 1)
	dc.OnOpen(func() {
		rw, err := dc.DetachWithDeadline()
		if err != nil {
			close(opened)
			return
		}
		opened <- rw
	})
	var rw datachannel.ReadWriteCloserDeadliner
	select {
	case rw = <-opened:
	case <-ctx.Done():
	}
	if rw == nil {
		dc.Close()
		return nil
	}
	c := newDCConn(dc, rw, tcpAddr(local, n.ephemeral()), tcpAddr(peer.IP, port), nil)
	c.usage = peer.usage
	conn, err = sshstream.ReadOffer(ctx, c, mode, true)
	if err != nil {
		return nil
	}
	n.mu.Lock()
	l.unclaimedUntil = time.Time{}
	n.mu.Unlock()
	n.dialedDirect.Add(1)
	if fastID != "" {
		// The peer has checked the port and registered the stream before its ACK.
		if f := fast.open(fastID, rw, c.local, c.remote, release); f != nil {
			f.usage = peer.usage
			return f
		}
		c.Close()
		return nil
	}
	c.released = release
	return conn
}

// accept 接住对端开的通道：按名单查它能不能开这个端口，再交给监听的一方。
func (n *pacNet) accept(dc *webrtc.DataChannel, link *p2pLink, fast *fastMux) {
	peerID := link.peerID
	label, ok := strings.CutPrefix(dc.Label(), "tcp:")
	if !ok {
		return
	}
	port, err := strconv.Atoi(label)
	dc.OnOpen(func() {
		rw, derr := dc.DetachWithDeadline()
		if derr != nil {
			return
		}
		if link.previousRun != "" {
			// The first channel can beat the connected callback. Let the
			// replacement win or lose before checking the current link.
			select {
			case <-link.ready:
			case <-link.ctx.Done():
				rw.Close()
				return
			}
		}
		if err == nil && port == 22 {
			// Join any still-running map refresh before the local ACL check.
			n.refreshSSH(link.ctx, peerID)
		} else if err == nil && port == screenPort {
			n.refreshScreen(link.ctx, peerID)
		}
		n.mu.Lock()
		var from netPeer
		allowed := false
		for _, p := range n.peers {
			if p.ID == peerID {
				from = p
				for _, accepted := range p.Accepts {
					allowed = allowed || accepted == port
				}
			}
		}
		l := n.listeners[port]
		local := n.self.IP
		var remote net.Addr
		var release func()
		if err == nil && allowed && l != nil && !n.closed && n.links[link.route.key(peerID)] == link &&
			(link.route != screenTURN || port == screenPort) {
			link.unclaimedUntil = time.Time{}
			release = n.holdChannelLocked(link, from)
			remote = tcpAddr(from.IP, n.ephemeral())
			if mode, stream := strings.CutPrefix(dc.Protocol(), sshChannel); port == 22 && stream && mode != "" && n.sshStreams {
				n.mu.Unlock()
				c := newDCConn(dc, rw, tcpAddr(local, port), remote, release)
				n.incomingSSH(c, from, mode, true)
				return
			}
			for n.callers[remote.String()].Name != "" {
				remote = tcpAddr(from.IP, n.ephemeral())
			}
			n.callers[remote.String()] = from.peer()
		}
		n.mu.Unlock()
		if remote == nil {
			rw.Close()
			return
		}
		released := func() {
			release()
			n.mu.Lock()
			delete(n.callers, remote.String())
			n.mu.Unlock()
		}
		var conn net.Conn
		if strings.HasPrefix(dc.Protocol(), fastProtocol) {
			if f := fast.open(dc.Protocol(), rw, tcpAddr(local, port), remote, released); f != nil {
				conn = f
			} else {
				rw.Close()
				released()
				return
			}
		} else {
			conn = newDCConn(dc, rw, tcpAddr(local, port), remote, released)
		}
		if _, err := rw.Write([]byte{1}); err != nil {
			conn.Close()
			return
		}
		select {
		case l.conns <- conn:
		case <-l.closed:
			conn.Close()
		case <-time.After(10 * time.Second):
			conn.Close()
		}
	})
}

func (l *p2pLink) selectedPair() (*webrtc.ICETransport, *webrtc.ICECandidatePair) {
	pc := l.up()
	if pc == nil || pc.ConnectionState() != webrtc.PeerConnectionStateConnected || pc.SCTP() == nil || pc.SCTP().Transport() == nil || pc.SCTP().Transport().ICETransport() == nil {
		return nil, nil
	}
	transport := pc.SCTP().Transport().ICETransport()
	pair, err := transport.GetSelectedCandidatePair()
	if err != nil || pair == nil || pair.Local == nil || pair.Remote == nil {
		return nil, nil
	}
	return transport, pair
}

func usesTURN(pair *webrtc.ICECandidatePair) bool {
	return pair.Local.Typ == webrtc.ICECandidateTypeRelay || pair.Remote.Typ == webrtc.ICECandidateTypeRelay
}

// relayed reports whether a pair is, or may be, carried by TURN. A check from the
// peer's TURN address can arrive before that candidate is signalled. ICE then
// calls the address peer reflexive and keeps that type, so usesTURN misses it.
func (l *p2pLink) relayed(pair *webrtc.ICECandidatePair) bool {
	if usesTURN(pair) {
		return true
	}
	if pair.Remote.Typ != webrtc.ICECandidateTypePrflx {
		return false
	}
	pc := l.up()
	return pc == nil || !signalledDirect(pair.Remote.Address, pc.GetStats())
}

// signalledDirect reports whether the peer announced address as its own.
func signalledDirect(address string, report webrtc.StatsReport) bool {
	for _, entry := range report {
		c, ok := entry.(webrtc.ICECandidateStats)
		if ok && c.Type == webrtc.StatsTypeRemoteCandidate && c.IP == address &&
			(c.CandidateType == webrtc.ICECandidateTypeHost || c.CandidateType == webrtc.ICECandidateTypeSrflx) {
			return true
		}
	}
	return false
}

// directPath 说明到 peer 现在是不是点对点、走的是直连还是 TURN。
func (n *pacNet) directPath(peerID string, pp *PeerPath) bool {
	n.mu.Lock()
	l := n.links[peerID]
	n.mu.Unlock()
	if l == nil {
		return false
	}
	transport, pair := l.selectedPair()
	if pair == nil {
		return false
	}
	if usesTURN(pair) {
		pp.Path, pp.Relay, pp.CurAddr = "relay", "cloudflare-turn", ""
	} else {
		pp.Path, pp.Relay, pp.CurAddr = "direct", "", net.JoinHostPort(pair.Remote.Address, strconv.Itoa(int(pair.Remote.Port)))
	}
	if stats, ok := transport.GetSelectedCandidatePairStats(); ok && stats.CurrentRoundTripTime > 0 {
		pp.LatencyMs = stats.CurrentRoundTripTime * 1000
	}
	return true
}

func (n *pacNet) closeLinks() {
	n.mu.Lock()
	n.closed = true
	n.pruneSSHLocked()
	links := n.links
	n.links = make(map[string]*p2pLink)
	n.mu.Unlock()
	for _, l := range links {
		l.close()
	}
}

// dcConn 把一条数据通道当成 net.Conn 用。
type dcConn struct {
	dc            sendQueue
	rw            datachannel.ReadWriteCloserDeadliner
	local, remote net.Addr
	released      func()
	usage         *peerUsage

	readMu sync.Mutex
	buf    []byte
	rest   []byte

	writeMu sync.Mutex
	writeBy atomic.Pointer[time.Time]
	window  *sshSendWindow
	low     chan struct{}
	closed  chan struct{}
	once    sync.Once
}

func newDCConn(dc *webrtc.DataChannel, rw datachannel.ReadWriteCloserDeadliner, local, remote net.Addr, released func()) *dcConn {
	c := &dcConn{dc: dc, rw: rw, local: local, remote: remote, released: released, buf: make([]byte, 64<<10),
		low: make(chan struct{}, 1), closed: make(chan struct{})}
	if dc.Label() == "tcp:22" {
		c.window = newSSHSendWindow(dc)
		dc.OnBufferedAmountLow(func() {
			if c.window.acknowledged(dc) {
				c.wakeWriter()
			}
		})
		return c
	}
	dc.SetBufferedAmountLowThreshold(p2pLowWater)
	dc.OnBufferedAmountLow(c.wakeWriter)
	return c
}

func (c *dcConn) Read(p []byte) (int, error) {
	c.readMu.Lock()
	defer c.readMu.Unlock()
	if len(c.rest) == 0 {
		count, err := c.rw.Read(c.buf)
		if err != nil {
			return 0, err
		}
		c.rest = c.buf[:count]
	}
	count := copy(p, c.rest)
	c.rest = c.rest[count:]
	if c.usage != nil {
		c.usage.rx.Add(int64(count))
	}
	return count, nil
}

func (c *dcConn) Write(p []byte) (int, error) {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	written := 0
	for len(p) > 0 {
		if err := c.waitWritable(); err != nil {
			return written, err
		}
		count, err := c.rw.Write(p[:min(len(p), p2pChunk)])
		written += count
		if c.window != nil {
			c.window.sentBytes(c.dc, count)
		}
		if c.usage != nil {
			c.usage.tx.Add(int64(count))
		}
		if err != nil {
			return written, err
		}
		p = p[count:]
	}
	return written, nil
}

func (c *dcConn) Close() error {
	var err error
	c.once.Do(func() {
		close(c.closed)
		err = c.rw.Close()
		if c.released != nil {
			c.released()
		}
	})
	return err
}

func (c *dcConn) LocalAddr() net.Addr               { return c.local }
func (c *dcConn) RemoteAddr() net.Addr              { return c.remote }
func (c *dcConn) SetReadDeadline(t time.Time) error { return c.rw.SetReadDeadline(t) }
func (c *dcConn) SetWriteDeadline(t time.Time) error {
	if err := c.rw.SetWriteDeadline(t); err != nil {
		return err
	}
	if t.IsZero() {
		c.writeBy.Store(nil)
	} else {
		c.writeBy.Store(&t)
	}
	c.wakeWriter()
	return nil
}
func (c *dcConn) SetDeadline(t time.Time) error {
	if err := c.rw.SetReadDeadline(t); err != nil {
		return err
	}
	return c.SetWriteDeadline(t)
}

var _ io.ReadWriteCloser = (*dcConn)(nil)
