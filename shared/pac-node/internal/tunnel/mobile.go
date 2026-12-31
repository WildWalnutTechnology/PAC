package tunnel

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math/rand/v2"
	"net"
	"net/http/httptrace"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/relay"
	"github.com/wuzihuang/pac/pac-node/internal/sshstream"
)

// NeedsJoin distinguishes a missing/revoked credential from transient network
// failures. Only the former should request a new one-time grant.
func NeedsJoin(err error) bool { return errors.Is(err, errNetLogin) }

var mobileServer = regexp.MustCompile("^server-([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$")

// Mobile apps may only open the advertised cloud SSH service. Do not resolve
// an IP, a device name, an alias or a port supplied by the web renderer.
func (n *pacNet) mobilePeer(server, host string) (netPeer, bool) {
	if !mobileServer.MatchString(server) || !cloudLabel.MatchString(host) {
		return netPeer{}, false
	}
	tag := "tag:cc-" + strings.ReplaceAll(strings.TrimPrefix(server, "server-"), "-", "")[:12]
	p, ok := n.find(host)
	return p, ok && p.Kind == "cloud" && p.Tag == tag && p.Hostname == host && slices.Contains(p.Ports, 22)
}

func (node *Node) DialMobileSSH(ctx context.Context, server, host string) (net.Conn, error) {
	n, ok := node.backend.(*pacNet)
	if !ok {
		return nil, errors.New("mobile: account network required")
	}
	p, allowed := n.mobilePeer(server, host)
	if !allowed || ctx.Err() != nil || n.sshMode(p) == "" {
		return nil, errors.New("mobile: cloud route unavailable")
	}
	return n.dialCloudSSH(ctx, host, p, n.link(p, 22))
}

// SuspendSSH and ResumeSSH bracket the time iOS keeps the app frozen. The
// cloud holds each session meanwhile, so coming back replaces only the wire.
func (node *Node) SuspendSSH() { node.suspendSSH(true) }

func (node *Node) ResumeSSH() { node.suspendSSH(false) }

func (node *Node) suspendSSH(suspend bool) {
	n, ok := node.backend.(*pacNet)
	if !ok {
		return
	}
	n.mu.Lock()
	since := n.sshSuspended
	n.sshSuspended = time.Time{}
	if suspend {
		n.sshSuspended = time.Now()
	}
	n.mu.Unlock()
	// The monotonic clock stops with a sleeping phone, so compare wall time.
	// A NAT or the edge may have dropped a pooled connection without a FIN,
	// and the first ticket would spend its whole budget on that silent socket.
	if away := time.Since(since.Round(0)); !suspend && !since.IsZero() && (away < 0 || away >= 5*time.Second) {
		n.http.CloseIdleConnections()
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	for _, b := range n.sessions {
		if b.listener != nil {
			continue
		}
		if suspend {
			b.stream.Suspend()
		} else {
			b.stream.Resume()
		}
	}
}

// MobilePath is a local snapshot. Never stall the SSH queue on a map refresh
// or substitute a network probe for the app's end-to-end runtime timing.
func (node *Node) MobilePath(server, host string) (path, relay string) {
	n, ok := node.backend.(*pacNet)
	if !ok {
		return "unknown", ""
	}
	p, ok := n.mobilePeer(server, host)
	if !ok {
		return "unknown", ""
	}
	pp, _ := n.reached(p)
	return pp.Path, pp.Relay
}

// A cloud container can have a private address per isolated app network.
// These are not Internet candidates. Forwarding each one to TURN repeats
// blocked permission requests and can starve the usable public pair. Keep
// the ICE sockets themselves so peer-reflexive checks still work behind NAT.
func mobileCandidate(candidate string) bool {
	fields := strings.Fields(candidate)
	if len(fields) < 8 || fields[6] != "typ" {
		return false
	}
	ip := net.ParseIP(fields[4])
	return ip != nil && ip.IsGlobalUnicast() && !ip.IsPrivate() && !ip.IsLoopback()
}

func mobileSDP(sdp string) string {
	lines := strings.Split(sdp, "\n")
	keep := lines[:0]
	for _, line := range lines {
		if strings.HasPrefix(line, "a=candidate:") && !mobileCandidate(line) {
			continue
		}
		keep = append(keep, line)
	}
	return strings.Join(keep, "\n")
}

// The old peer expires after 6s disconnected + 20s failed. Allow about two
// seconds for the new ticket, WSS upgrade and exchange of descriptions.
const mobileSignalDelay = 24 * time.Second

// A reused HTTP/2 connection can stay silent for the entire five-second
// startup budget. Leave time for retry's one-second pause and a fresh TLS
// connection. Keep the full budget for new connections and active replies.
// This is only for the saved-node map, never a join or a one-use ticket.
func (n *pacNet) mobileStartupMap(ctx context.Context, first time.Duration) (netMap, error) {
	var m netMap
	err := n.retry(ctx, func() error {
		attempt := ctx
		var reused atomic.Bool
		if first > 0 {
			var cancel context.CancelFunc
			attempt, cancel = context.WithCancel(ctx)
			defer cancel()
			var silent atomic.Bool
			attempt = httptrace.WithClientTrace(attempt, &httptrace.ClientTrace{
				GotConn: func(c httptrace.GotConnInfo) {
					reused.Store(c.Reused)
					silent.Store(c.Reused)
				},
				GotFirstResponseByte: func() { silent.Store(false) },
			})
			timer := time.AfterFunc(first, func() {
				if silent.Load() {
					cancel()
				}
			})
			defer timer.Stop()
			first = 0
		}
		data, err := n.postWithReader(attempt, "/map", map[string]bool{"startup": true}, func(ctx context.Context, body io.Reader) ([]byte, error) {
			if reused.Load() {
				return n.readOpeningMap(ctx, body)
			}
			return io.ReadAll(body)
		})
		if err != nil {
			return err
		}
		var fresh netMap
		if err := json.Unmarshal(data, &fresh); err != nil {
			return err
		}
		m = fresh
		return nil
	})
	return m, err
}

// A stale HTTP/2 connection can deliver a successful status but no map.
// Allow one fresh observation of the same saved node near the end of the
// five-second startup window. Never duplicate a join, a ticket, a refusal
// or even a slow map that has begun transferring. Either response can win.
func (n *pacNet) readOpeningMap(ctx context.Context, body io.Reader) ([]byte, error) {
	const delay = 3250 * time.Millisecond
	if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < delay+500*time.Millisecond {
		return io.ReadAll(body)
	}
	type result struct {
		body []byte
		err  error
	}
	results := make(chan result, 2)
	started := make(chan struct{})
	go func() {
		reader := bufio.NewReader(body)
		_, err := reader.Peek(1)
		close(started)
		if err != nil {
			results <- result{err: err}
			return
		}
		data, err := io.ReadAll(reader)
		results <- result{data, err}
	}()
	count := 1
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-started:
	case <-time.After(delay):
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		count++
		n.http.CloseIdleConnections()
		go func() {
			data, err := n.post(ctx, "/map", map[string]bool{"startup": true})
			results <- result{data, err}
		}()
	}
	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case r := <-results:
			count--
			var refused *netRefusal
			if count == 0 || (r.err == nil && json.Valid(r.body)) || NeedsJoin(r.err) || errors.As(r.err, &refused) {
				return r.body, r.err
			}
		}
	}
}

// The separate relay can spend its full pairing window waiting for an
// absent cloud listener. On initial SSH open, allow one fresh authorization
// after an explicit 5xx without Retry-After. A missing response, a partial
// ticket, a refusal and a stream resume are never retried here.
func (n *pacNet) mobileOpeningTicket(ctx context.Context, host string, peer netPeer, body map[string]any) ([]byte, error) {
	data, err := n.ticket(ctx, body)
	if !errors.Is(err, relay.ErrServer) {
		return data, err
	}
	wait := 200*time.Millisecond + rand.N(200*time.Millisecond)
	if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < wait+time.Second {
		return nil, err
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(wait):
	}
	if !n.currentSSHPeer(host, peer) || n.sshMode(peer) != sshstream.Open {
		return nil, sshstream.ErrRefused
	}
	return n.ticket(ctx, body)
}

// Report a category only. A failed ticket or WebSocket dial can contain
// private request details, and is not evidence of an unreachable ICE pair.
var errSignalTransport = errors.New("signaling transport unavailable")

func mobileSignalError(err error) error {
	if !stopSSHRecovery(err) && (errors.Is(err, relay.ErrServer) ||
		relay.IsDialFailure(err) || errors.Is(err, context.DeadlineExceeded)) {
		return errSignalTransport
	}
	return nil
}

func mobileSignalAt(err error, started, now time.Time) time.Time {
	switch {
	case errors.Is(err, errNoPeerSDP):
		return started.Add(mobileSignalDelay)
	case errors.Is(err, errSignalTransport):
		// Give the initial SSH route time to authenticate and require a
		// quiet interval even when a DNS or TLS dial exhausted its budget.
		at := started.Add(6 * time.Second)
		if next := now.Add(time.Second); next.After(at) {
			return next
		}
		return at
	}
	return time.Time{}
}

// After a force-quit the cloud can retain the previous ICE pair until its
// disconnect and failure timers expire. An authenticated signaling socket
// can then close without an SDP. This and a transient signaling outage
// get at most one fresh offer while SSH keeps using WSS. Never retry a
// denied ticket, an ordinary NAT failure, an idle session, or a different
// device or cloud installation.
func (n *pacNet) retryMobileSignal(l *p2pLink, p netPeer, at time.Time) bool {
	select {
	case <-l.ctx.Done():
		return false
	case <-l.ready:
		return false
	case <-time.After(time.Until(at)):
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.closed || n.links[p.ID] != l || n.ice == nil || !p2pEnabled() || l.ctx.Err() != nil || l.up() != nil {
		return false
	}
	for _, b := range n.sessions {
		if b.listener == nil && b.peer.ID == p.ID && b.peer.usage == p.usage &&
			b.peer.IP == p.IP && b.peer.Tag == p.Tag && b.peer.Hostname == p.Hostname &&
			b.stream.Interactive() && n.validSSHLocked(b) {
			l.unclaimedUntil = time.Now().Add(unclaimedLinkTTL)
			return true
		}
	}
	return false
}
