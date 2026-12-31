package tunnel

import (
	"context"
	"net"
	"slices"
	"time"

	"github.com/pion/webrtc/v4"
)

// Mobile viewer sessions and forced TURN pairs carry only screen traffic.
// Invalidate it on a map revocation, without affecting the cloud SSH pair.
// A missed heartbeat alone isn't a revocation. An incoming negotiation can
// precede the desktop's first map containing a newly enrolled phone.
func (l *p2pLink) keepScreenLocked(self, next netPeer, old *netPeer, peer netPeer) bool {
	if l == nil || l.route != screenTURN && l.screenRun == "" && l.remoteScreenRun == "" {
		return true
	}
	if self.ID != next.ID || self.IP != next.IP || self.Kind != "device" || next.Kind != "device" || peer.Kind != "device" {
		return false
	}
	if old != nil && (old.IP != peer.IP || old.Hostname != peer.Hostname || old.Kind != peer.Kind) {
		return false
	}
	if l.route == screenTURN && (!slices.Contains(peer.Ports, screenPort) || !slices.Contains(peer.Accepts, screenPort)) {
		return false
	}
	return (l.screenRun == "" || slices.Contains(peer.Ports, screenPort)) &&
		(l.remoteScreenRun == "" || slices.Contains(peer.Accepts, screenPort))
}

func (n *pacNet) acceptsScreenLocked(from netPeer) bool {
	return !n.closed && n.ice != nil && p2pEnabled() && n.self.Kind == "device" && from.Kind == "device" &&
		n.listeners[screenPort] != nil && slices.ContainsFunc(n.peers, func(p netPeer) bool {
		return p.ID == from.ID && p.IP == from.IP && p.Hostname == from.Hostname && p.Kind == "device" && slices.Contains(p.Accepts, screenPort)
	})
}

// Only a successful DTLS negotiation on a new authenticated device signal may
// replace the same phone's abandoned pair. Legacy peers, duplicate offers and
// failed negotiations leave the previous link and its active channels alone.
func (n *pacNet) rejoinScreen(conn net.Conn, from netPeer, previous *p2pLink, previousRun string, offer, trickle bool) {
	next := newP2PLink(from.ID)
	next.route = previous.route
	next.pending = 1
	next.previousRun = previousRun
	ctx, cancel := context.WithTimeout(previous.ctx, 12*time.Second)
	pc, err := n.negotiate(ctx, conn, next, from.ID, offer, trickle)
	cancel()
	n.mu.Lock()
	previous.checkingRestart = false
	key := previous.route.key(from.ID)
	replace := err == nil && pc != nil && pc.ConnectionState() == webrtc.PeerConnectionStateConnected &&
		n.links[key] == previous && n.acceptsScreenLocked(from) &&
		next.remoteScreenRun != "" && next.remoteScreenRun != previous.remoteScreenRun
	if replace {
		n.links[key] = next
	}
	n.mu.Unlock()
	if !replace {
		next.close()
		if pc != nil {
			pc.Close()
		}
		return
	}
	n.settle(next, pc)
	previous.close()
}
