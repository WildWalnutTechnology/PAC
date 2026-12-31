package tunnel

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"slices"

	"github.com/wuzihuang/pac/pac-node/internal/sshstream"
)

// MobileScreenTarget is assembled by the native account host from the current
// cloud route and inventory. The page only selects a linked device ID.
type MobileScreenTarget struct {
	Server   string      `json:"server"`
	Cloud    string      `json:"cloud"`
	NodeID   string      `json:"nodeId"`
	Hostname string      `json:"hostname"`
	Address  string      `json:"address"`
	Route    screenRoute `json:"route,omitempty"`
}

// MobileScreenPath pins a single cloud SSH session and an already negotiated
// device pair. Neither the renderer nor an ACO response can choose a port.
type MobileScreenPath struct {
	Controller string
	Path       string
	node       *Node
	target     MobileScreenTarget
	stream     *sshstream.Stream
	peer       netPeer
	link       *p2pLink
}

var accountRange = netip.MustParsePrefix("100.64.0.0/10")

func accountAddress(ip string) bool {
	addr, err := netip.ParseAddr(ip)
	return err == nil && accountRange.Contains(addr)
}

// MobileScreen never waits for signaling. prepare starts ICE only, concurrently
// with ACO's permission check.
func (node *Node) MobileScreen(target MobileScreenTarget, prepare bool) *MobileScreenPath {
	p := node.screenCandidate(target, prepare)
	if p == nil {
		return nil
	}
	_, pair := p.link.selectedPair()
	if pair == nil {
		return nil
	}
	p.Path = "p2p"
	if usesTURN(pair) {
		p.Path = "turn"
	} else if target.Route == screenTURN {
		return nil
	}
	return p
}

// WaitMobileScreen joins the selected negotiation without starting another dial
// or extending its life.
func (node *Node) WaitMobileScreen(ctx context.Context, target MobileScreenTarget) *MobileScreenPath {
	p := node.screenCandidate(target, false)
	if p == nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return nil
	case <-p.Done():
		return nil
	case <-p.link.ready:
	}
	// A close also wakes the waiter. Recheck the account, ACL and the exact
	// cloud session and device link before returning a routable address.
	r := node.MobileScreen(target, false)
	if ctx.Err() != nil || !p.sameRoute(r) {
		return nil
	}
	return r
}

func (node *Node) screenCandidate(target MobileScreenTarget, prepare bool) *MobileScreenPath {
	route := target.Route
	if route == "" {
		route = screenNormal
	}
	if route != screenNormal && route != screenTURN {
		return nil
	}
	n, ok := node.backend.(*pacNet)
	if !ok || !p2pEnabled() || target.NodeID == "" || !cloudLabel.MatchString(target.Hostname) || !accountAddress(target.Address) {
		return nil
	}
	cloud, ok := n.mobilePeer(target.Server, target.Cloud)
	if !ok {
		return nil
	}
	n.mu.Lock()
	var stream *sshstream.Stream
	for _, b := range n.sessions {
		if b.listener == nil && b.peer.ID == cloud.ID && b.peer.usage == cloud.usage && n.validSSHLocked(b) {
			if stream != nil {
				n.mu.Unlock()
				return nil
			}
			stream = b.stream
		}
	}
	controller := n.self.IP
	var peer netPeer
	if stream != nil && n.ice != nil && accountAddress(controller) && controller != target.Address && n.self.ID != target.NodeID {
		for _, p := range n.peers {
			if p.ID == target.NodeID && p.Hostname == target.Hostname && p.IP == target.Address && p.Kind == "device" && p.Online && slices.Contains(p.Ports, screenPort) {
				peer = p
				break
			}
		}
	}
	l := n.links[route.key(peer.ID)]
	n.mu.Unlock()
	if peer.ID == "" {
		return nil
	}
	select {
	case <-stream.Done():
		return nil
	default:
	}
	if prepare {
		l = n.openLink(peer, 0, true, route)
	}
	if l == nil {
		return nil
	}
	return &MobileScreenPath{Controller: controller, node: node, target: target, stream: stream, peer: peer, link: l}
}

func (p *MobileScreenPath) Done() <-chan struct{} { return p.stream.Done() }

func (p *MobileScreenPath) sameRoute(r *MobileScreenPath) bool {
	return r != nil && r.stream == p.stream && r.peer.usage == p.peer.usage && r.link == p.link && r.Controller == p.Controller
}

func (p *MobileScreenPath) current() bool {
	r := p.node.MobileScreen(p.target, false)
	return p.sameRoute(r) && r.Path == p.Path
}

// Dial opens only the encrypted screen service. No lookup by address, TCP
// socket, general-purpose relay or alternate peer on failure.
func (p *MobileScreenPath) Dial(ctx context.Context) (net.Conn, error) {
	if p.current() {
		n := p.node.backend.(*pacNet)
		if c := n.direct(ctx, p.peer, screenPort, p.link, ""); c != nil {
			if ctx.Err() == nil && p.current() {
				return c, nil
			}
			c.Close()
		}
	}
	return nil, errors.New("mobile: screen route unavailable")
}
