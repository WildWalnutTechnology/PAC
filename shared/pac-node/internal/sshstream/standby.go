package sshstream

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"runtime"
	"slices"
	"time"
)

// A reservation uses an already authenticated Resume without another SSH login.
// Epoch zero is never a valid replacement. The current wire stays authoritative
// until a second, normal claim reaches the stream actor.
const (
	reserveTag   = ^uint64(0) - 1
	reserveReady = "\x04PAC1"
	directProof  = 6 << 10
	reserveTTL   = 3 * time.Minute
	reserveIdle  = 40 * time.Second
	weakRTT      = 85 * time.Millisecond
)

// EnableStandby must be called before publishing or starting the stream.
// The listener advertises support with an initial v1 no-op ACK. Older
// devices ignore it and older listeners never receive a reservation.
func (s *Stream) EnableStandby() { s.standby = true }

// Interactive lets the listener watch one waiting cloud socket more closely.
// ACK and keepalive traffic alone cannot keep that watch active.
func (s *Stream) Interactive() bool {
	return s.ctx.Err() == nil && time.Now().Unix()-s.lastTraffic.Load() < int64(reserveIdle/time.Second)
}

type standbyLease struct {
	cancel  context.CancelFunc
	backlog chan uint64

	// Only the stream actor updates these. A partial ACK must not
	// reset the age of a continuously backlogged reply.
	started, reported time.Time
	cursor            uint64
}

// Only the listener can see a reply queued behind a missing fragment.
// A single cursor on the standby path tells the device how far
// behind it is. It neither acknowledges data nor changes the active epoch.
func (l *standbyLease) report(c net.Conn, stop <-chan struct{}) {
	for {
		select {
		case <-stop:
			return
		case sent := <-l.backlog:
			if c.SetWriteDeadline(time.Now().Add(300*time.Millisecond)) != nil ||
				writeSSHFrames(c, []sshFrame{{seq: reserveTag, ack: sent}}, make([]byte, sshHeader)) != nil {
				l.cancel()
				return
			}
		}
	}
}

func (s *Stream) waitForClaim(route Route) (Claim, error) {
	c := route.Conn
	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	lease := &standbyLease{cancel: cancel, backlog: make(chan uint64, 1)}
	if !s.reserved.CompareAndSwap(nil, lease) {
		return Claim{}, errSSHFrame
	}
	defer s.reserved.CompareAndSwap(lease, nil)
	var claim Claim
	err := sshHandshake(ctx, c, reserveTTL, func() error {
		if err := c.SetWriteDeadline(time.Now().Add(2 * time.Second)); err != nil {
			return err
		}
		reply := []byte(reserveReady)
		if route.Direct {
			// A restored SCTP association can carry tiny headers while
			// ordinary multi-packet SSH replies still stall. Prove the
			// downlink before committing any application bytes to it.
			reply = append(reply, make([]byte, directProof)...)
		}
		if err := writeSSHBytes(c, reply); err != nil {
			return err
		}
		stop, done := make(chan struct{}), make(chan struct{})
		go func() { defer close(done); lease.report(c, stop) }()
		defer func() { close(stop); <-done }()
		// A reply may already be stuck with no further reads or writes
		// to wake the actor when the new standby finishes pairing.
		s.notifyReady()
		var err error
		claim, err = readClaim(c)
		return err
	})
	return claim, err
}

type standbyAck struct {
	ack uint64
	err error
}

type standbyRoute struct {
	route      Route
	reply      <-chan standbyAck
	backlog    <-chan uint64
	behind     uint64
	atNotice   uint64
	check      time.Time
	lastLag    time.Time
	lagReports int
	rtt        time.Duration
	expires    time.Time
}

func (p *standbyRoute) noteBacklog(now time.Time, sent, recv uint64, direct bool, r *sshRecovery) {
	if sent <= recv || sent-recv > Window || sent <= p.behind {
		return
	}
	p.behind, p.atNotice, p.check = sent, recv, now.Add(45*time.Millisecond)
	// Ordered SCTP can keep returning small ACKs while every large
	// response takes seconds. Require repeated, distinct backlogs and
	// an authenticated relay whose measured RTT is at most half as long.
	if !direct || p.route.Direct || p.rtt <= 0 || sent-recv < 2 ||
		r.latency.samples < 3 || r.latency.mean < max(300*time.Millisecond, 2*p.rtt) {
		p.lagReports = 0
		return
	}
	if now.Sub(p.lastLag) > 7*time.Second {
		p.lagReports = 0
	}
	// The standby and the data channel race. Receiving one more frame
	// before the next cursor arrives is common on a slow but live path.
	// Require a substantial first burst, then tolerate that partial drain.
	if sent-recv < 3 && p.lagReports == 0 {
		return
	}
	if now.Sub(p.lastLag) >= 1500*time.Millisecond {
		p.lagReports++
		p.lastLag = now
	}
}

func reserveSSH(ctx context.Context, route Route, id ID) error {
	c := route.Conn
	timeout := 2 * time.Second
	if route.Direct {
		timeout = 750 * time.Millisecond
		if runtime.GOOS == "ios" {
			// A 6 KiB proof can lose its final fragment. The primary wire
			// remains active while the candidate retransmits it.
			timeout = 1500 * time.Millisecond
		}
	}
	return sshHandshake(ctx, c, timeout, func() error {
		req := binary.BigEndian.AppendUint64(id[:], 0)
		req = binary.BigEndian.AppendUint64(req, reserveTag)
		if err := writeSSHBytes(c, req); err != nil {
			return err
		}
		var ready [len(reserveReady)]byte
		if _, err := io.ReadFull(c, ready[:]); err != nil {
			return err
		}
		if string(ready[:]) != reserveReady {
			return errSSHFrame
		}
		if route.Direct {
			_, err := io.CopyN(io.Discard, c, directProof)
			return err
		}
		return nil
	})
}

func standbyReader(c net.Conn) (<-chan standbyAck, <-chan uint64) {
	// Keep servicing WebSocket control frames and observe a revoked or
	// expired offer immediately. This is also the only reader of the ACK.
	reply := make(chan standbyAck, 1)
	backlog := make(chan uint64, 1)
	go func() {
		ack, err := readCommit(c, true, backlog)
		reply <- standbyAck{ack, err}
	}()
	return reply, backlog
}

type standbyResult struct {
	standbyRoute
	err error
}

func (s *Stream) prepare(ctx context.Context, a Attempt, result chan<- standbyResult) {
	dial, cancel := context.WithTimeout(ctx, Grace/3)
	defer cancel()
	route, err := s.dial(dial, a)
	out := standbyResult{err: err}
	allowed := !route.Direct || (!s.relayOnly && !a.Direct)
	if err == nil && route.Conn != nil && allowed {
		start := time.Now()
		out.err = reserveSSH(dial, route, s.id)
		if out.err == nil {
			out.reply, out.backlog = standbyReader(route.Conn)
			out.route = route
			out.rtt = time.Since(start)
			out.expires = start.Add(reserveTTL - Grace)
		}
	}
	select {
	case result <- out:
		if out.route.Conn != nil {
			return
		}
	case <-ctx.Done():
	}
	if route.Conn != nil {
		route.Close()
	}
}

// Only frames already dispatched on the old wire can accompany a claim.
// Their sequence numbers do not change. This saves a full round trip for
// input, and a lost claim or ACK still leaves the ordinary replay window.
func (q *sshQueue) replayPrefix() []sshFrame {
	prefix := q.pending[:q.sent-q.acked]
	left := relayBatch*frameSize - claimSize
	for i, f := range prefix {
		left -= sshHeader + len(f.data)
		if left < 0 {
			prefix = prefix[:i]
			break
		}
	}
	// The actor can trim its queue as soon as it hands off this slice.
	// Frame payloads are immutable, so only the descriptors need copying.
	return slices.Clone(prefix)
}

func (s *Stream) activate(p standbyRoute, epoch, ack uint64, early []sshFrame) {
	m := sshMove{route: p.route, epoch: epoch, prepared: true}
	start := time.Now()
	m.err = sshHandshake(s.ctx, p.route.Conn, min(1500*time.Millisecond, max(550*time.Millisecond, 3*p.rtt)), func() error {
		preamble := sshPermit{epoch: epoch, ack: ack, early: early}
		var err error
		m.replayed, err = preamble.send(p.route.Conn, s.id)
		if err != nil {
			return err
		}
		select {
		case first := <-p.reply:
			m.ack = first.ack
			return first.err
		case <-s.ctx.Done():
			return s.ctx.Err()
		}
	})
	m.commitRTT = time.Since(start)
	select {
	case s.move <- m:
	case <-s.ctx.Done():
		p.route.Close()
	}
}

// Owned by run. Do not warm an idle shell, a fast LAN, a losing initial
// offer, or an old peer. An active high-latency session gets at most one
// extra socket. No application payload flows on it while parked.
type standbyState struct {
	standbyRoute
	mobile              bool
	capable             bool
	activity, retry     time.Time
	riskUntil, lastRead time.Time
	lastProbe           time.Time
	mobileProbe         gapProbe
	lastRTT, commitRTT  time.Duration
	preparing           chan standbyResult
	cancel              context.CancelFunc
}

// An SSH keepalive and its reply are small, isolated writes in opposite
// directions. Require a burst or a substantial transfer to keep a spare.
func (b *standbyState) traffic(now, previous time.Time, size int) {
	if size >= 1024 || now.Sub(previous) < 3*time.Second {
		b.activity = now
	}
}

func (b *standbyState) discard() {
	if b.cancel != nil {
		b.cancel()
		b.cancel, b.preparing = nil, nil
	}
	if b.route.Conn != nil {
		go b.route.Close()
		b.standbyRoute = standbyRoute{}
	}
}

func (b *standbyState) received(out standbyResult, now time.Time, r *sshRecovery) {
	b.discard()
	if out.route.Conn != nil {
		b.standbyRoute = out.standbyRoute
		return
	}
	b.retry = now.Add(20 * time.Second)
	if errors.Is(out.err, ErrBusy) {
		r.throttled = now.Add(Grace)
	}
	if errors.Is(out.err, ErrRefused) {
		b.capable = false
	}
}

func (b *standbyState) maintain(s *Stream, clock *sshSchedule, r *sshRecovery, direct, active bool) {
	if !b.capable {
		return
	}
	if b.route.Conn != nil || b.preparing != nil {
		if clock.due(b.expires) || clock.due(b.activity.Add(reserveIdle)) {
			b.discard()
		}
		return
	}
	// Do not let a string of handshake-only replacements bypass the
	// retry budget by continually reserving and activating new paths.
	if !active || r.moving || (r.unconfirmed && r.failures > 1) || clock.now.Before(b.retry) ||
		clock.now.Before(r.throttled) || clock.now.Sub(b.activity) > 4*time.Second {
		return
	}
	if r.latency.samples >= 3 && r.latency.mean >= weakRTT {
		b.riskUntil, b.lastRTT = clock.now.Add(time.Minute), r.latency.mean
	}
	// Re-arm as soon as a weak session changes paths. A second failure may
	// arrive before three new measurement round trips have elapsed.
	if !clock.now.Before(b.riskUntil) && clock.now.Sub(r.holdUntil) > time.Minute {
		return
	}
	// Let an imminent ICE upgrade settle before opening another WSS.
	if !direct && !s.relayOnly && !r.promote.IsZero() && r.promote.Sub(clock.now) < 3*time.Second {
		return
	}
	ctx, cancel := context.WithCancel(s.ctx)
	b.preparing = make(chan standbyResult)
	b.cancel = cancel
	go s.prepare(ctx, Attempt{
		Prepare: true, Direct: direct, Latency: r.latency.mean,
		ReuseOnly: !direct && !s.relayOnly && clock.now.Before(r.holdUntil),
	}, b.preparing)
}

// A full queue on a high-RTT path is normal while bytes are arriving.
// Count payload, including fragmented writes, never control frames.
// This short concession only affects backlog hints, not a stalled uplink.
func (w *sshWire) notePayload(now time.Time, n int) {
	w.partial += n
	if w.partial < Payload {
		return
	}
	w.partial -= Payload
	const spacing = 150 * time.Millisecond
	if now.Sub(w.chunkAt) <= spacing {
		w.flowingUntil = now.Add(spacing)
	}
	w.chunkAt = now
}

// Do not discard a paired relay and buy another ticket to compare paths.
// Its verified RTT is the cost of activation. Bulk transfer ACKs alone
// are not evidence that direct delivery has slowed down.
func (b *standbyState) preferRelay(now time.Time, r *sshRecovery, wire *sshWire, recv uint64) bool {
	if wire == nil || !wire.Direct || b.route.Conn == nil || b.route.Direct ||
		r.moving || r.unconfirmed || now.Before(wire.flowingUntil) || now.Before(r.throttled) {
		return false
	}
	return (b.lagReports >= 2 && b.behind > recv) ||
		(r.relay.faster(now) && b.rtt > 0 && b.rtt <= 3*r.relay.latest/4)
}

// A warmed fallback only needs a short margin for jitter. Cold recovery
// retains its conservative timeout. Give a progressing download extra time.
func (b *standbyState) needed(clock *sshSchedule, r *sshRecovery, wire *sshWire, tx *sshQueue, recv uint64) bool {
	if b.route.Conn == nil || r.moving || clock.now.Before(r.throttled) {
		return false
	}
	if wire == nil {
		return true
	}
	mean := r.latency.mean
	if r.latency.samples < 3 && b.commitRTT > 0 {
		// The first ACK after a move can be behind a large reply. Blend
		// it with the actual claim RTT until regular samples take over.
		if mean == 0 {
			mean = b.commitRTT
		} else if b.commitRTT < mean {
			mean = (mean + b.commitRTT) / 2
		}
	}
	if mean == 0 {
		mean = b.lastRTT
	}
	// This also covers the very first push on an otherwise quiet session.
	// The cursor cannot request a move while the receiver is catching up.
	faster := b.rtt > 0 && 4*b.rtt < 3*mean
	quiet := max(150*time.Millisecond, min(mean, 350*time.Millisecond))
	// A new SCTP association is still ramping up. Give small gaps a
	// full round trip unless this path has already stalled recently.
	recentFailure := r.hold != 0 && clock.now.Sub(r.holdUntil) < time.Minute
	if faster && recentFailure && b.behind > recv && b.behind-recv >= 3 {
		quiet = 120 * time.Millisecond
		// Right after returning to ICE a lone fragment can arrive just
		// before another stall. Only shorten this wait for two batches
		// still missing and a relay at least twice as fast. Preserve the
		// full margin as soon as more than one frame makes progress.
		if wire.Direct && !r.unconfirmed && r.latency.samples >= 2 &&
			mean >= max(300*time.Millisecond, 2*b.rtt) &&
			b.behind-recv >= 2*relayBatch && recv-b.atNotice <= 1 {
			quiet = max(60*time.Millisecond, min(quiet, b.rtt/3))
		}
	} else if faster && b.lagReports > 0 && b.behind > recv && b.behind-recv >= 3 {
		quiet = 200 * time.Millisecond
	} else if faster && b.behind > recv && b.behind-recv >= 6 {
		quiet = 180 * time.Millisecond
	}
	// A late mobile SCTP packet can be retransmitted faster than a
	// round trip to an already measured, slower relay. A broken wire
	// still switches immediately. Never extend a faster spare's deadline.
	grace := b.mobileGrace(wire, mean)
	if grace > 0 && b.behind > recv {
		quiet = max(quiet, grace)
	}
	check := b.check
	if grace > 0 && b.behind > recv && !tx.waiting.IsZero() {
		// A late backlog cursor and the actual ACK can be racing each
		// other. Neither may charge the time before this request.
		if expires := tx.waiting.Add(grace); expires.After(check) {
			check = expires
		}
	} else if grace > 0 && b.behind > recv && b.behind-recv <= 2 && !check.IsZero() {
		// For the first small reply after idle, lastRead predates the
		// request. Start a bounded retransmission window at the notice.
		check = check.Add(min(grace, 650*time.Millisecond))
	}
	if b.behind > recv && clock.due(check) &&
		(wire.flowingUntil.IsZero() || clock.due(wire.flowingUntil)) && clock.due(b.lastRead.Add(quiet)) {
		return true
	}
	waiting := tx.waiting
	if waiting.IsZero() {
		return false
	}
	// An old probe ACK may arrive after newer input was lost. The input
	// has already had part of its round trip. Keep giving a progressing
	// multi-frame transfer room, without restarting the entire timeout.
	if tx.sent > tx.acked && !tx.lastSent.IsZero() && tx.lastSent.Before(waiting) {
		if !clock.due(waiting.Add(max(100*time.Millisecond, mean/2))) {
			return false
		}
		waiting = tx.lastSent
	}
	margin := max(95*time.Millisecond, mean/4, 2*r.latency.deviation)
	if r.latency.samples < 3 {
		// The initial deviation is seeded at half the RTT, not observed jitter.
		margin = max(110*time.Millisecond, mean/4)
	}
	// On a noisy path with a much faster spare, allow one short burst of
	// jitter, but don't let past retransmission delays accumulate here.
	if faster {
		margin = min(max(margin, mean-b.rtt), max(175*time.Millisecond, mean/3))
	}
	delay := max(270*time.Millisecond, mean+margin)
	if r.unconfirmed {
		// SCTP can still be draining retransmissions on a restored ICE
		// pair. Give its first data ACK time before reversing a promotion.
		delay = max(delay, 490*time.Millisecond)
	}
	probing := len(tx.pending) != 0 && len(tx.pending[0].data) == 0
	if probing && !r.unconfirmed && faster && recentFailure {
		// A few bytes of a large response can trickle through a blocked
		// ordered channel. When the backup proved faster, bound the wait
		// for the numbered ACK independently of that partial response.
		delay = max(240*time.Millisecond, mean+80*time.Millisecond)
		if b.lastRead.After(waiting) {
			delay = max(delay, min(b.lastRead.Sub(waiting)+mean/2, 2*mean))
		}
	} else {
		delay += min(300*time.Millisecond, max(0, b.lastRead.Sub(waiting)))
	}
	return clock.due(waiting.Add(wire.writeGrace(clock.now, waiting, mean, max(delay, grace))))
}

func (b *standbyState) mobileGrace(wire *sshWire, mean time.Duration) time.Duration {
	if !b.mobile || !wire.Direct || b.route.Direct || mean < 80*time.Millisecond || b.rtt < mean {
		return 0
	}
	// The 600ms mobile retransmission still needs its return trip and
	// a small allowance for the peer's delayed ACK and local scheduling.
	return min(time.Second, max(750*time.Millisecond+mean, mean+b.rtt))
}

// Reuse the already proven spare instead of discarding it and racing
// another 6 KiB proof against release of the peer's one reservation slot.
// Respect all retry and throttling deadlines, even after ICE recovers.
func (b *standbyState) readyDirect(now time.Time, r *sshRecovery, wire *sshWire) bool {
	return b.mobile && wire != nil && !wire.Direct && b.route.Conn != nil && b.route.Direct &&
		!r.moving && !r.unconfirmed && !now.Before(r.holdUntil) && !now.Before(r.throttled) &&
		!r.promote.IsZero() && !now.Before(r.promote) && b.rtt > 0 && b.rtt < r.latency.mean
}

// A fast LAN normally has no reservation. Start its cold dial sooner
// when a measured, negotiated path suddenly disappears. The actor will
// recheck progress before permitting the new connection to claim it.
func (b *standbyState) coldDeadline(r *sshRecovery, w *sshWire, now, waiting time.Time) time.Time {
	if waiting.IsZero() || w == nil {
		return time.Time{}
	}
	if !b.capable || b.route.Conn != nil || r.unconfirmed || r.latency.samples < 3 || r.latency.mean >= weakRTT {
		deadline := r.stallAt(waiting)
		// A cold dial would discard the already paired spare. Do not
		// start it in the middle of the mobile retransmission window.
		if b.route.Conn != nil {
			if expires := waiting.Add(b.mobileGrace(w, r.latency.mean)); expires.After(deadline) {
				return expires
			}
		}
		return deadline
	}
	delay := max(250*time.Millisecond, 2*r.latency.mean+4*r.latency.deviation)
	delay += min(300*time.Millisecond, max(0, b.lastRead.Sub(waiting)))
	return waiting.Add(w.writeGrace(now, waiting, r.latency.mean, delay))
}

func (wire *sshWire) writeGrace(now, waiting time.Time, mean, delay time.Duration) time.Duration {
	// Dispatch briefly sets writing even on a fast socket. Recheck at
	// the normal deadline before classifying it as backpressure.
	if now.Sub(waiting) < delay {
		return delay
	}
	// A writer that briefly hit backpressure has not yet given its peer a
	// round trip to reply. Limit this concession even on a permanently
	// blocked socket. A silent drop after a fast write gets no extra time.
	if wire.writing.Load() {
		delay = max(delay, 460*time.Millisecond)
	}
	if slowed := time.Unix(0, wire.lastSlow.Load()).Sub(waiting); slowed > 0 {
		delay = max(delay, mean+min(450*time.Millisecond, slowed+70*time.Millisecond))
	}
	return delay
}

func (s *Stream) reportBacklog(clock *sshSchedule, tx *sshQueue, latency, relayRTT time.Duration) {
	lease := s.reserved.Load()
	if lease == nil {
		return
	}
	if tx.waiting.IsZero() || tx.sent <= tx.acked {
		lease.started = time.Time{}
		return
	}
	if lease.started.IsZero() {
		lease.started = tx.waiting
	}
	if tx.sent <= lease.cursor {
		return
	}
	delay := max(310*time.Millisecond, latency+90*time.Millisecond)
	interval := 2 * time.Second
	since := tx.waiting
	if tx.sent-tx.acked >= 3 {
		delay = max(220*time.Millisecond, min(310*time.Millisecond, latency))
		since = lease.started
		// On a long relay path a full window can drain and refill without
		// ever emptying. Give each real ACK one measured round trip before
		// reporting a stall. Use the wire minimum, not a queue-inflated RTT.
		// Direct paths have no relay window and retain the shorter deadline.
		if relayRTT > 310*time.Millisecond {
			since = tx.waiting
			delay = min(850*time.Millisecond, relayRTT+2*sshAckDelay)
		}
		interval = 750 * time.Millisecond
		if lease.cursor <= tx.acked {
			// A previous, already-delivered burst should not suppress
			// the only notice for a new blocked response.
			interval = 500 * time.Millisecond
		}
	}
	if !clock.due(since.Add(delay)) || !clock.due(lease.reported.Add(interval)) {
		return
	}
	select {
	case lease.backlog <- tx.sent:
		lease.cursor = tx.sent
	default:
	}
	lease.reported = clock.now
}

// Number the next outgoing ACK after a real request drains. If a larger
// reply stalls partway through, this detects the gap without waiting for
// another user action. A pure ACK cannot schedule another quick probe.
func (b *standbyState) afterWrite(now time.Time) time.Time {
	if (b.route.Conn != nil || b.preparing != nil) && now.Sub(b.lastProbe) >= 300*time.Millisecond {
		b.lastProbe = now
		return now.Add(sshAckDelay)
	}
	return now.Add(time.Second)
}

// An isolated request has no following packets to reveal a gap to SCTP.
// During a measured stall only, ask for three spaced cumulative ACKs using
// existing numbered empty frames. They carry no SSH data. Never keep an idle
// channel awake, add probes to a bulk transfer, or extend a recovery deadline.
type gapProbe struct {
	started, next time.Time
	left          int
}

func (p *gapProbe) check(clock *sshSchedule, tx *sshQueue, r *sshRecovery, wire *sshWire) {
	if wire == nil || !wire.Direct || r.moving || r.unconfirmed ||
		tx.waiting.IsZero() || tx.sent == tx.acked || len(tx.pending) > 6 ||
		tx.sent-tx.acked != uint64(len(tx.pending)) || clock.now.Before(wire.flowingUntil) {
		p.left = 0
		return
	}
	if p.left == 0 {
		if clock.now.Sub(p.started) < 2*time.Second || r.latency.samples < 2 ||
			r.latency.mean < 85*time.Millisecond || r.latency.mean > 500*time.Millisecond ||
			clock.now.Sub(r.lastWrite) > 6*time.Second {
			return
		}
		after := max(200*time.Millisecond, r.latency.mean+max(65*time.Millisecond, r.latency.mean/4))
		if !clock.due(tx.waiting.Add(after)) {
			return
		}
		p.started, p.next, p.left = clock.now, clock.now, 3
	}
	if clock.due(p.next) {
		tx.push(nil)
		p.left--
		p.next = clock.now.Add(2 * sshAckDelay)
	}
}
