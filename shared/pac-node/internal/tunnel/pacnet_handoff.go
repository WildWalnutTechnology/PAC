package tunnel

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"regexp"
	"slices"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/relay"
	"github.com/wuzihuang/pac/pac-node/internal/sshstream"
)

const (
	sshChannel = "pac-ssh/1/"
	sshLimit   = 64
	// An iPhone or iPad app is frozen seconds after it leaves the screen and
	// may stay that way for the rest of the day. The SSH server behind this
	// node must not probe its clients (sshd ClientAliveInterval): a frozen
	// phone cannot answer inside the encrypted stream, and sshd would end the
	// held session about a minute in.
	sshHold = 24 * time.Hour
)

type sshBinding struct {
	stream     *sshstream.Stream
	self, peer netPeer
	listener   *netListener
}

var cloudLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// The App sends a hint after direct consent, while building the SSH route.
// Only negotiate ICE for the exact name in the current account map. Port zero
// opens no application channel and the unused link expires automatically.
func (n *pacNet) prepareSSH(ctx context.Context, hostname string) {
	if !p2pEnabled() || !cloudLabel.MatchString(hostname) {
		return
	}
	p, known := n.find(hostname)
	if !known {
		n.refreshSSH(ctx, "")
		p, known = n.find(hostname)
	}
	if known && p.Hostname == hostname && p.Online && n.sshMode(p) == sshstream.Open && ctx.Err() == nil {
		n.link(p, 0)
	}
}

// A new installation can reach its peer before the next 30 s map refresh.
// Share the existing request and leave most of the SOCKS budget for transport.
func (n *pacNet) refreshSSH(ctx context.Context, caller string) {
	n.mu.Lock()
	enabled := n.sshStreams && !n.closed
	if caller == "" {
		enabled = enabled && n.self.Kind == "device"
	} else {
		p, _ := n.sshPeerLocked(caller, true)
		enabled = enabled && n.self.Kind == "cloud" && p.ID == "" && n.listeners[22] != nil
	}
	n.mu.Unlock()
	if enabled {
		probe, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		defer cancel()
		n.updateMap(probe, false)
	}
}

// The control plane authorizes each new relay and P2P signaling connection.
// Fence the stream as well, including across removal and re-addition of a peer
// at the same address. Only the original local listener can accept a resume.
func (n *pacNet) sshPeerLocked(id string, incoming bool) (netPeer, bool) {
	if n.closed || !n.sshStreams || n.self.ID == "" || id == "" {
		return netPeer{}, false
	}
	for _, p := range n.peers {
		if p.ID != id || p.usage == nil || p.IP == "" {
			continue
		}
		if incoming {
			return p, n.self.Kind == "cloud" && p.Kind == "device" && slices.Contains(p.Accepts, 22) && n.listeners[22] != nil
		}
		return p, n.self.Kind == "device" && p.Kind == "cloud" && slices.Contains(p.Ports, 22)
	}
	return netPeer{}, false
}

func (n *pacNet) validSSHLocked(b sshBinding) bool {
	p, ok := n.sshPeerLocked(b.peer.ID, b.listener != nil)
	return ok && n.self.ID == b.self.ID && n.self.IP == b.self.IP && n.self.Tag == b.self.Tag &&
		p.IP == b.peer.IP && p.Tag == b.peer.Tag && p.Hostname == b.peer.Hostname &&
		p.usage == b.peer.usage && (b.listener == nil || b.listener == n.listeners[22])
}

func (n *pacNet) pruneSSHLocked() {
	for _, b := range n.sessions {
		if !n.validSSHLocked(b) {
			b.stream.Stop()
		}
	}
}

// A recently active direct session needs a working spare too, even after
// the physical channel is gone. Idle shells use the ordinary standby rate.
func (n *pacNet) servingSSH() bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	for _, b := range n.sessions {
		if b.listener != nil && b.stream.Interactive() {
			return true
		}
	}
	return false
}

func (n *pacNet) bindSSHLocked(b sshBinding, route sshstream.Route) net.Conn {
	id := b.stream.ID()
	if !n.validSSHLocked(b) || len(n.sessions) >= sshLimit || n.sessions[id].stream != nil {
		return nil
	}
	if n.sessions == nil {
		n.sessions = make(map[sshstream.ID]sshBinding)
	}
	b.stream.EnableStandby()
	if b.listener == nil && !n.sshSuspended.IsZero() {
		b.stream.Suspend()
	}
	n.sessions[id] = b
	if b.listener != nil {
		n.callers[route.RemoteAddr().String()] = b.peer.peer()
	}
	c := b.stream.Start(route)
	n.done.Go(func() {
		<-b.stream.Done()
		n.mu.Lock()
		delete(n.sessions, id)
		if b.listener != nil {
			delete(n.callers, route.RemoteAddr().String())
		}
		n.mu.Unlock()
	})
	return c
}

func (n *pacNet) sshMode(p netPeer) string {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.validSSHLocked(sshBinding{self: n.self, peer: p}) {
		return sshstream.Open
	}
	return ""
}

// Only notify streams bound to the current ICE pair and peer installation.
func (n *pacNet) directChanged(link *p2pLink, ready bool) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.links[link.peerID] != link {
		return
	}
	for _, b := range n.sessions {
		if b.listener == nil && b.peer.ID == link.peerID && n.validSSHLocked(b) {
			if ready {
				b.stream.DirectReady()
			} else {
				b.stream.DirectInterrupted()
			}
		}
	}
}

func stopSSHRecovery(err error) bool {
	var refusal *netRefusal
	return errors.Is(err, errNetLogin) || errors.As(err, &refusal) ||
		errors.Is(err, relay.ErrUpgradeRefused) || errors.Is(err, relay.ErrRateLimited) ||
		errors.Is(err, sshstream.ErrRefused) || errors.Is(err, sshstream.ErrBusy)
}

func (n *pacNet) redialSSH(host string, p netPeer) sshstream.Redial {
	return func(ctx context.Context, attempt sshstream.Attempt) (sshstream.Route, error) {
		if !n.currentSSHPeer(host, p) || n.sshMode(p) == "" {
			return sshstream.Route{}, sshstream.ErrRefused
		}
		direct := func(ctx context.Context) net.Conn {
			var link *p2pLink
			if attempt.Direct || attempt.Prepare {
				// The relay may be waiting on the control plane. A parallel
				// attempt can reuse ICE but must not initiate new signaling.
				n.mu.Lock()
				link = n.links[p.ID]
				n.mu.Unlock()
			} else {
				link = n.link(p, 22)
			}
			if link == nil || !p2pEnabled() {
				return nil
			}
			if attempt.Promote || attempt.Prepare {
				var route PeerPath
				if !n.directPath(p.ID, &route) || route.Path != "direct" {
					return nil
				}
				// Don't upgrade a fast relay to a known slower ICE pair.
				if attempt.Latency > 0 && route.LatencyMs > max(80, 1.25*float64(attempt.Latency)/float64(time.Millisecond)) {
					return nil
				}
			}
			return n.direct(ctx, p, 22, link, sshstream.Resume)
		}
		viaRelay := func(ctx context.Context) (net.Conn, error) {
			// Failure recovery shares one deadline across ticket, WSS and
			// resume. A shorter ticket cap would starve high-RTT relays on
			// every retry. Optional probes below still have a short deadline.
			return n.dialWithTicket(ctx, host, 22, p, ticketPath{mode: sshstream.Resume, resume: attempt})
		}
		var c net.Conn
		var err error
		switch {
		case attempt.Prepare:
			// Only reuse an already connected, consented ICE pair. On
			// relay-only networks reserve another authorized WSS instead.
			if !attempt.Direct {
				c = direct(ctx)
				if c != nil || ctx.Err() != nil || attempt.ReuseOnly {
					break
				}
			}
			// Share the reservation limit across all SSH streams to this
			// installation. A parked socket is not the reported user path.
			if !p.usage.standby.CompareAndSwap(false, true) {
				return sshstream.Route{}, nil
			}
			c, err = viaRelay(ctx)
			if err != nil || c == nil {
				p.usage.standby.Store(false)
			}
		case attempt.Promote && attempt.Direct:
			// Try one relay on sustained slow ACKs. Keep the working wire if
			// today's gateway or control plane is itself slow.
			probe, cancel := context.WithTimeout(ctx, attempt.HeadStart())
			defer cancel()
			c, err = viaRelay(probe)
		case attempt.Promote:
			// Never allocate a standby WSS socket to look for direct ICE.
			c = direct(ctx)
		case !attempt.Direct:
			// The relay died. Keep a slow data-channel open from delaying
			// a new WSS ticket, and let an existing ICE path win immediately.
			c, err = raceSSH(ctx, 180*time.Millisecond, direct, viaRelay)
		default:
			// Give WSS time to win on a weak ICE path. A silent ticket
			// service must not block another channel on a still-live pair.
			c, err = chooseSSH(ctx, attempt.HeadStart(), true, direct, viaRelay)
		}
		if err != nil {
			if errors.Is(err, relay.ErrRateLimited) || errors.Is(err, sshstream.ErrBusy) {
				return sshstream.Route{}, sshstream.ErrBusy
			}
			if stopSSHRecovery(err) {
				return sshstream.Route{}, sshstream.ErrRefused
			}
			return sshstream.Route{}, err
		}
		if c == nil {
			return sshstream.Route{}, nil
		}
		var activated func()
		if relayConn, ok := c.(*netConn); ok && attempt.Prepare {
			relayConn.closed = func() { p.usage.standby.Store(false) }
			activated = func() {
				p.usage.standby.Store(false)
				relayConn.onRelay()
			}
		}
		if !n.currentSSHPeer(host, p) || n.sshMode(p) == "" {
			c.Close()
			return sshstream.Route{}, sshstream.ErrRefused
		}
		_, isDirect := c.(*dcConn)
		return sshstream.Route{Conn: c, Direct: isDirect, Activated: activated}, nil
	}
}

func (n *pacNet) adoptSSH(host string, p netPeer, c net.Conn) (net.Conn, error) {
	offer, ok := c.(*sshstream.Offer)
	if !ok {
		return c, nil
	}
	s := sshstream.New(offer.ID, n.redialSSH(host, p))
	_, direct := offer.Conn.(*dcConn)
	n.mu.Lock()
	app := n.bindSSHLocked(sshBinding{s, n.self, p, nil}, sshstream.Route{Conn: offer.Conn, Direct: direct})
	n.mu.Unlock()
	if app == nil {
		s.Stop()
		c.Close()
		return nil, sshstream.ErrRefused
	}
	return app, nil
}

func sshTicketMode(data []byte, mode string) string {
	var t struct {
		Mode string `json:"sshStream"`
	}
	if mode != "" && json.Unmarshal(data, &t) == nil && t.Mode == mode {
		return mode
	}
	return ""
}

// incomingSSH handles only explicitly negotiated SSH. An older map or a just
// joined device can still use the legacy authenticated WSS open. Never deliver
// a resume to the local SSH listener as a fresh connection.
func (n *pacNet) incomingSSH(raw net.Conn, from netPeer, mode string, direct bool) bool {
	if mode == "" {
		return false
	}
	if !direct && mode == sshstream.Open && from.Kind == "device" && from.ID != "" {
		n.refreshSSH(context.Background(), from.ID)
	}
	n.mu.Lock()
	p, ok := n.sshPeerLocked(from.ID, true)
	l := n.listeners[22]
	self := n.self
	legacy := !n.closed && self.Kind == "cloud" && from.Kind == "device" && from.ID != "" && l != nil
	full := len(n.sessions) >= sshLimit
	n.mu.Unlock()
	if !ok || p.IP != from.IP || from.Kind != "device" || (mode == sshstream.Open && full) {
		if legacy && mode == sshstream.Open && !direct && !ok && p.ID == "" {
			return false
		}
		raw.Close()
		return true
	}
	// A relay admission slot lasts for this physical WSS only.
	released := make(chan struct{})
	conn := &netConn{Conn: raw, local: tcpAddr(self.IP, 22), remote: tcpAddr(p.IP, n.ephemeral()), closed: func() { close(released) }}
	route := sshstream.Route{Conn: conn, Direct: direct}
	_ = conn.SetDeadline(time.Now().Add(4 * time.Second))
	switch mode {
	case sshstream.Open:
		id, err := sshstream.SendOffer(conn)
		if err != nil {
			conn.Close()
			return true
		}
		_ = conn.SetDeadline(time.Time{})
		s := sshstream.New(id, nil)
		n.mu.Lock()
		if p.OS == "ios" {
			s.EnableHold(sshHold)
			// The app keeps one session per computer and resumes it when
			// it can. A new one means the held one has no owner left, for
			// example after the app was force-quit.
			for _, b := range n.sessions {
				if b.listener == l && b.peer.ID == p.ID && b.stream.Detached() {
					b.stream.Stop()
				}
			}
		}
		for n.callers[conn.remote.String()].Name != "" {
			conn.remote = tcpAddr(p.IP, n.ephemeral())
		}
		app := n.bindSSHLocked(sshBinding{s, self, p, l}, route)
		n.mu.Unlock()
		if app == nil {
			s.Stop()
			conn.Close()
			return true
		}
		select {
		case l.conns <- app:
		case <-s.Done():
			app.Close()
		case <-l.closed:
			s.Stop()
			app.Close()
		case <-time.After(10 * time.Second):
			s.Stop()
			app.Close()
		}
	case sshstream.Resume:
		claim, err := sshstream.ReadClaim(conn)
		if err != nil {
			conn.Close()
			return true
		}
		n.mu.Lock()
		b, found := n.sessions[claim.ID]
		allowed := found && b.listener == l && b.peer.ID == p.ID && b.peer.usage == p.usage && n.validSSHLocked(b)
		n.mu.Unlock()
		if !allowed {
			sshstream.Refuse(conn)
			conn.Close()
			return true
		}
		_ = conn.SetDeadline(time.Time{})
		if !b.stream.Attach(route, claim) {
			conn.Close()
		}
	default:
		conn.Close()
	}
	if !direct {
		n.waitRelayRelease(conn, released)
	}
	return true
}
