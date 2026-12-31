package relay

import (
	"context"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/sshstream"
)

// Only the App's loopback broker and the cloud service opt in. An old
// endpoint still receives raw SSH. A resume never sends data to an old peer.
const (
	sshStreamHeader = "X-Pac-SSH-Stream"
	sshListen       = "listen"
	maxSSHStreams   = 64
)

func validSSHPeer(peer string) bool {
	if len(peer) != 64 {
		return false
	}
	_, err := hex.DecodeString(peer)
	return err == nil
}

// DialBroker uses a fresh ticket for each physical path. The broker capability
// remains bound to one computer and policy revision; it cannot pick a host.
func DialBroker(ctx context.Context, issue func(ctx context.Context, resume bool) ([]byte, error), recent *RegionalCooldown) (net.Conn, *RegionalCooldown, error) {
	data, err := issue(ctx, false)
	if err != nil {
		return nil, nil, err
	}
	b := brokerDial{http: client(nil), issue: issue}
	c, selected, err := pickRelay(ctx, data, relayPreference{recent: recent}, func(ctx context.Context, t ticket, competing bool) (net.Conn, error) {
		c, err := b.open(ctx, t)
		if err == nil && competing {
			return readySSH(ctx, c, pairingWait)
		}
		return c, err
	})
	// Only the selected brokerConn can be written by the caller. Its first
	// write enables redial, and subsequent moves are serialized by Stream.
	b.recent.Store(selected)
	return c, selected, err
}

type brokerDial struct {
	http   *http.Client
	issue  func(ctx context.Context, resume bool) ([]byte, error)
	recent atomic.Pointer[RegionalCooldown]
}

// Only the route selected by ProxyCommand writes client bytes. Losing offers
// must not use the broker to obtain additional tickets.
type brokerConn struct {
	net.Conn
	used      atomic.Bool
	deadlines <-chan int64
}

// BrokerDeadlines is scoped to the winning SSH connection. A competing
// regional dial buffers the banner, preserving the underlying broker stream.
func BrokerDeadlines(c net.Conn) <-chan int64 {
	if wrapped, ok := c.(*sshStream); ok {
		c = wrapped.Conn
	}
	if b, ok := c.(*brokerConn); ok {
		return b.deadlines
	}
	return nil
}

func (c *brokerConn) Write(p []byte) (int, error) {
	if len(p) > 0 {
		c.used.Store(true)
	}
	return c.Conn.Write(p)
}

func (b *brokerDial) open(ctx context.Context, t ticket) (net.Conn, error) {
	c, preface, err := dialTracked(ctx, b.http, t, pairingWait, 0, dialOptions{mode: sshstream.Open})
	if err != nil || preface == "" {
		return c, err
	}
	if preface != sshstream.Open {
		go c.Close()
		return nil, errInvalid
	}
	negotiated, err := sshstream.ReadOffer(ctx, c, sshstream.Open, false)
	if err != nil {
		return nil, err
	}
	offer, ok := negotiated.(*sshstream.Offer)
	if !ok {
		go c.Close()
		return nil, errInvalid
	}
	out := new(brokerConn)
	revision := t.Revision
	s := sshstream.New(offer.ID, func(ctx context.Context, attempt sshstream.Attempt) (sshstream.Route, error) {
		if !out.used.Load() {
			return sshstream.Route{}, sshstream.ErrRefused
		}
		data, err := b.issue(ctx, true)
		if err != nil {
			return sshstream.Route{}, resumeError(err)
		}
		// Renew with fresh credentials and the last successful order only.
		// Don't pay the full cold-start delay when a live session is stuck.
		preference := relayPreference{recent: b.recent.Load(), maxHeadStart: attempt.HeadStart(), standby: attempt.Prepare}
		c, selected, err := pickRelay(ctx, data, preference, func(ctx context.Context, next ticket, _ bool) (net.Conn, error) {
			if next.Revision != revision {
				return nil, sshstream.ErrRefused
			}
			raw, mode, err := dialTracked(ctx, b.http, next, pairingWait, 0, dialOptions{mode: sshstream.Resume})
			if err != nil {
				return nil, resumeError(err)
			}
			if mode != sshstream.Resume {
				go raw.Close()
				return nil, sshstream.ErrRefused
			}
			// Competing regional and global sockets only read the readiness
			// marker. Only the winning path receives a stream ID or epoch.
			return attempt.ReadRelayResume(ctx, raw)
		})
		return sshstream.Route{Conn: c, Activated: func() { b.recent.Store(selected) }}, resumeError(err)
	})
	s.EnableStandby()
	out.Conn = s.StartRelay(offer.Conn)
	out.deadlines = s.RelayDeadlines()
	return out, nil
}

func resumeError(err error) error {
	switch {
	case errors.Is(err, ErrUpgradeRefused), errors.Is(err, errInvalid):
		return sshstream.ErrRefused
	case errors.Is(err, ErrRateLimited):
		return sshstream.ErrBusy
	default:
		return err
	}
}

func stopResume(err error) bool {
	return errors.Is(err, sshstream.ErrRefused) || errors.Is(err, sshstream.ErrBusy)
}

type sshSession struct {
	peer     string
	revision int64
	stream   *sshstream.Stream
}

// Each cloud service instance owns its own in-memory sessions. A gateway
// replacement can reach the same sshd socket, never a new sshd or a direct peer.
type sshSessions struct {
	mu      sync.Mutex
	active  map[sshstream.ID]sshSession
	opening int
}

func (r *sshSessions) serving() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.opening > 0 {
		return true
	}
	for _, session := range r.active {
		if session.stream.Interactive() {
			return true
		}
	}
	return false
}

// A disconnected stream owns its sshd connection during the grace period
// even after its physical slot is released. Reserve before dialing localhost.
func (r *sshSessions) open(ctx context.Context, wire net.Conn, peer string, revision int64, ssh func(context.Context) (net.Conn, error)) (net.Conn, *sshstream.Stream) {
	r.mu.Lock()
	if len(r.active)+r.opening >= maxSSHStreams {
		r.mu.Unlock()
		return nil, nil
	}
	r.opening++
	r.mu.Unlock()

	local, err := ssh(ctx)
	var id sshstream.ID
	if err == nil {
		id, err = sshstream.SendOffer(wire)
	}
	r.mu.Lock()
	r.opening--
	if err != nil || r.active[id].stream != nil {
		r.mu.Unlock()
		if local != nil {
			local.Close()
		}
		return nil, nil
	}
	s := sshstream.New(id, nil)
	s.EnableStandby()
	if r.active == nil {
		r.active = make(map[sshstream.ID]sshSession)
	}
	r.active[id] = sshSession{peer, revision, s}
	r.mu.Unlock()
	return local, s
}

// Finish this physical offer as soon as it retires. runCloud closes the
// underlying socket and releases its admission slot independently of sshd.
type offerConn struct {
	net.Conn
	released chan struct{}
	once     sync.Once
}

func (c *offerConn) Close() error {
	c.once.Do(func() { close(c.released) })
	return nil
}

func (r *sshSessions) serve(ctx context.Context, wg *sync.WaitGroup, raw net.Conn, preface string, revision int64, ssh func(context.Context) (net.Conn, error)) {
	mode, peer, ok := strings.Cut(preface, " ")
	if !ok || !validSSHPeer(peer) || revision <= 0 {
		return
	}
	wire := &offerConn{Conn: raw, released: make(chan struct{})}
	_ = wire.SetDeadline(time.Now().Add(4 * time.Second))
	switch mode {
	case sshstream.Open:
		local, s := r.open(ctx, wire, peer, revision, ssh)
		if s == nil {
			return
		}
		_ = wire.SetDeadline(time.Time{})
		app := s.StartRelay(wire)
		wg.Go(func() {
			bridge(ctx, local, app)
			if ctx.Err() != nil {
				s.Stop()
			}
			<-s.Done()
			r.mu.Lock()
			delete(r.active, s.ID())
			r.mu.Unlock()
		})
	case sshstream.Resume:
		claim, err := sshstream.ReadClaim(wire)
		if err != nil {
			return
		}
		r.mu.Lock()
		session, ok := r.active[claim.ID]
		r.mu.Unlock()
		if !ok || session.revision != revision || session.peer != peer {
			sshstream.Refuse(wire)
			return
		}
		_ = wire.SetDeadline(time.Time{})
		if !session.stream.Attach(sshstream.Route{Conn: wire}, claim) {
			return
		}
	default:
		return
	}
	select {
	case <-wire.released:
	case <-ctx.Done():
	}
}
