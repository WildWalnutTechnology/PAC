// Package sshstream preserves one authenticated SSH byte stream across
// re-authorized physical connections. The caller owns the peer and policy checks.
package sshstream

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"runtime"
	"sync"
	"sync/atomic"
	"time"
)

// Only an explicitly negotiated SSH connection uses this framing. SSH
// still authenticates and encrypts the one byte stream. A frame number belongs
// to the stream, not the wire, so an ACK lost with the old wire is harmless.
const (
	frameSize   = 16 << 10
	relayBatch  = (64 << 10) / frameSize
	sshHeader   = 18 // sequence, cumulative ACK, length (big endian)
	Payload     = frameSize - sshHeader
	Window      = 128 // <2 MiB unconfirmed in each direction, then backpressure
	sshFinish   = ^uint64(0)
	Grace       = 15 * time.Second
	sshAckDelay = 20 * time.Millisecond
	finishWait  = 500 * time.Millisecond
)

type ID [32]byte

var (
	ErrBusy     = errors.New("sshstream: SSH handoff throttled")
	errSSHFrame = errors.New("sshstream: invalid SSH stream frame")
	ErrRefused  = errors.New("sshstream: SSH stream no longer available")
)

type sshFrame struct {
	seq, ack uint64
	data     []byte
}

// Zero with no payload acknowledges data. A numbered empty frame asks
// for an ACK after a one-way burst. Finish is an explicit application close.
func readSSHFrame(c net.Conn) (sshFrame, error) {
	var h [sshHeader]byte
	if _, err := io.ReadFull(c, h[:]); err != nil {
		return sshFrame{}, err
	}
	f := sshFrame{seq: binary.BigEndian.Uint64(h[:]), ack: binary.BigEndian.Uint64(h[8:])}
	size := int(binary.BigEndian.Uint16(h[16:]))
	if size > Payload || (size != 0 && (f.seq == 0 || f.seq == sshFinish)) {
		return sshFrame{}, errSSHFrame
	}
	if size > 0 {
		f.data = make([]byte, size)
		if _, err := io.ReadFull(c, f.data); err != nil {
			return sshFrame{}, err
		}
	}
	return f, nil
}

// Several complete v1 frames may share a single WSS message. They keep
// separate sequence numbers so a cut mid-message can resume over either path.
type sshBatch struct {
	frames [relayBatch]sshFrame
	count  int
}

func writeSSHFrames(c net.Conn, frames []sshFrame, buf []byte) error {
	out := buf[:0]
	for _, f := range frames {
		if len(f.data) > Payload || len(buf)-len(out) < sshHeader+len(f.data) {
			return errSSHFrame
		}
		out = appendFrame(out, f, f.ack)
	}
	return writeSSHBytes(c, out)
}

func appendFrame(out []byte, f sshFrame, ack uint64) []byte {
	out = binary.BigEndian.AppendUint64(out, f.seq)
	out = binary.BigEndian.AppendUint64(out, ack)
	out = binary.BigEndian.AppendUint16(out, uint16(len(f.data)))
	return append(out, f.data...)
}

type Route struct {
	net.Conn
	Direct bool
	// Activated publishes a prepared route only after the peer commits it.
	Activated func()
}

// Neither a blocked socket write nor an old reader may hold up a handoff.
// Each wire owns its own channels; a retired reader cannot deliver late data.
type sshWire struct {
	Route
	// Only the stream actor accounts for delivery on this wire. A
	// replacement does not inherit the old path's throughput.
	partial               int
	chunkAt, flowingUntil time.Time
	window                relayWindow
	writing               atomic.Bool
	lastSlow              atomic.Int64
	in                    chan sshFrame
	out                   chan sshBatch
	done                  chan struct{}
}

func startSSHWire(route Route) *sshWire {
	w := &sshWire{Route: route, in: make(chan sshFrame), out: make(chan sshBatch), done: make(chan struct{})}
	go func() {
		defer close(w.in)
		for {
			f, err := readSSHFrame(w.Conn)
			if err != nil {
				if !errors.Is(err, errSSHFrame) {
					return
				}
				f.seq = sshFinish // invalid framing ends the session, never redial
			}
			select {
			case w.in <- f:
			case <-w.done:
				return
			}
			if err != nil {
				return
			}
		}
	}()
	go func() {
		size := frameSize
		if !route.Direct {
			size *= relayBatch
		}
		buf := make([]byte, size)
		defer w.Close()
		for {
			select {
			case <-w.done:
				return
			case batch := <-w.out:
				start := time.Now()
				w.writing.Store(true)
				err := writeSSHFrames(w.Conn, batch.frames[:batch.count], buf)
				if time.Since(start) >= 50*time.Millisecond {
					w.lastSlow.Store(time.Now().UnixNano())
				}
				w.writing.Store(false)
				if err != nil || batch.frames[0].seq == sshFinish {
					return
				}
			}
		}
	}()
	return w
}

func (w *sshWire) retire() {
	close(w.done)
	// Interrupt both directions even when the peer stopped reading.
	_ = w.SetDeadline(time.Now())
}

type sshQueue struct {
	pending              []sshFrame
	acked, sent, highest uint64
	packed               uint64 // the held frame whose array this queue alone owns
	waiting, lastSent    time.Time
}

func (q *sshQueue) push(data []byte) {
	q.pending = append(q.pending, sshFrame{seq: q.acked + uint64(len(q.pending)) + 1, data: data})
}

func (q *sshQueue) advance(ack uint64, now time.Time) bool {
	if ack > q.highest {
		return false
	}
	if ack <= q.acked {
		return true
	}
	count := ack - q.acked
	clear(q.pending[:count])
	q.pending = q.pending[count:]
	q.acked = ack
	q.sent = max(q.sent, ack)
	q.waiting = time.Time{}
	if q.sent > q.acked {
		q.waiting = now
	}
	return true
}

func (q *sshQueue) dispatched(seq uint64, now time.Time) {
	if seq == 0 {
		return
	}
	q.sent = seq
	q.lastSent = now
	q.highest = max(q.highest, seq)
	if q.waiting.IsZero() {
		q.waiting = now
	}
}

type sshPermit struct {
	epoch, ack uint64
	early      []sshFrame
}

type sshMove struct {
	route      Route
	epoch, ack uint64
	prepared   bool
	replayed   uint64
	commitRTT  time.Duration
	err        error
}

// Only the device initiates a replacement. A prospective path must first
// complete a peer-authorized open, then ask the current stream to commit it.
type Redial func(ctx context.Context, attempt Attempt) (Route, error)

type Stream struct {
	relayOnly   bool
	standby     bool
	holdFor     time.Duration // listener only, see EnableHold
	detached    atomic.Bool
	suspended   atomic.Bool // device only, see Suspend
	lifecycle   chan struct{}
	reserved    atomic.Pointer[standbyLease]
	lastTraffic atomic.Int64
	id          ID
	ctx         context.Context
	stop        context.CancelFunc
	dial        Redial // nil on the listener
	move        chan sshMove
	ready       chan struct{}
	interrupted chan struct{}
	pathChanged chan time.Time
	done        chan struct{}
	recoverBy   atomic.Pointer[time.Time]
	deadlines   chan int64 // single producer, only on an outgoing broker stream
}

func New(id ID, dial Redial) *Stream {
	ctx, stop := context.WithCancel(context.Background())
	return &Stream{
		id: id, ctx: ctx, stop: stop, dial: dial, move: make(chan sshMove),
		ready: make(chan struct{}, 1), interrupted: make(chan struct{}, 1),
		pathChanged: make(chan time.Time, 1), lifecycle: make(chan struct{}, 1),
		done: make(chan struct{}),
	}
}

type appConn struct {
	net.Conn
	local, remote net.Addr
	closing       func()
	stream        *Stream
}

func (c *appConn) Close() error {
	c.closing()
	return c.Conn.Close()
}

func (c *appConn) LocalAddr() net.Addr  { return c.local }
func (c *appConn) RemoteAddr() net.Addr { return c.remote }

// RecoveryRemaining lets a caller with its own heartbeat respect this exact
// stream's repair deadline, even when another connection uses the same peer.
func (c *appConn) RecoveryRemaining() time.Duration { return c.stream.RecoveryRemaining() }

// NetworkPathChanged hints that a usable network appeared. Only notify the
// current repair. The deadline identifies it even if the hint arrives late.
func (c *appConn) NetworkPathChanged() {
	s := c.stream
	if deadline := s.recoverBy.Load(); deadline != nil && s.ctx.Err() == nil {
		select {
		case s.pathChanged <- *deadline:
		default:
		}
	}
}

func (s *Stream) ID() ID                { return s.id }
func (s *Stream) Done() <-chan struct{} { return s.done }
func (s *Stream) Stop()                 { s.stop() }

// RecoveryRemaining is a local scheduling hint, never proof of liveness.
// Only a failed path, not an upgrade or ordinary unacknowledged traffic,
// should delay a replacement SSH login.
func (s *Stream) RecoveryRemaining() time.Duration {
	if deadline := s.recoverBy.Load(); deadline != nil && s.ctx.Err() == nil {
		return max(0, time.Until(*deadline))
	}
	return 0
}

// RelayDeadlines reports a local Unix millisecond deadline or zero on
// recovery. A slow ProxyCommand must never block the SSH stream. Only the
// latest transition matters, and retries cannot extend the original deadline.
func (s *Stream) RelayDeadlines() <-chan int64 { return s.deadlines }

func (s *Stream) setRecovery(deadline *time.Time) {
	old := s.recoverBy.Swap(deadline)
	if s.deadlines == nil || old == deadline || (old != nil && deadline != nil && old.Equal(*deadline)) {
		return
	}
	var value int64
	if deadline != nil {
		value = deadline.UnixMilli()
	}
	select {
	case <-s.deadlines:
	default:
	}
	s.deadlines <- value
}

// DirectReady wakes a live relay stream after ICE completes.
func (s *Stream) DirectReady() {
	s.notifyReady()
}

func (s *Stream) notifyReady() {
	select {
	case s.ready <- struct{}{}:
	default:
	}
}

// DirectInterrupted is only a hint. Probe once even on an idle subscription.
func (s *Stream) DirectInterrupted() {
	select {
	case s.interrupted <- struct{}{}:
	default:
	}
}

// StartRelay disallows ICE promotion for the independent SSH relay, even
// when the machine has other routes. It can only renew its authorized relay.
func (s *Stream) StartRelay(c net.Conn) net.Conn {
	s.relayOnly = true
	if s.dial != nil {
		s.deadlines = make(chan int64, 1)
	}
	return s.Start(Route{Conn: c})
}

// net.Pipe supplies normal net.Conn deadlines and backpressure to the existing
// SSH proxy, independent of the lifetime or addresses of the underlying paths.
func (s *Stream) Start(route Route) net.Conn {
	s.lastTraffic.Store(time.Now().Unix())
	app, inner := net.Pipe()
	fromApp := make(chan []byte)
	want := make(chan int)
	toApp := make(chan []byte, Window)
	drained := make(chan struct{})
	closing := make(chan struct{})
	go func() {
		defer close(fromApp)
		buf := make([]byte, relayBatch*Payload)
		for {
			var limit int
			select {
			case <-s.ctx.Done():
				return
			case limit = <-want:
			}
			n, err := inner.Read(buf[:limit])
			if n > 0 {
				select {
				case fromApp <- bytes.Clone(buf[:n]):
				case <-s.ctx.Done():
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	go func() {
		defer close(drained)
		for data := range toApp {
			if _, err := inner.Write(data); err != nil {
				return
			}
		}
	}()
	go func() {
		defer close(s.done)
		defer s.stop()
		defer inner.Close()
		finished := s.run(route, want, fromApp, toApp, closing)
		close(toApp)
		if finished {
			select {
			case <-drained:
			case <-s.ctx.Done():
			case <-time.After(2 * time.Second):
			}
		}
	}()
	return &appConn{
		Conn: app, local: route.LocalAddr(), remote: route.RemoteAddr(),
		closing: sync.OnceFunc(func() { close(closing) }), stream: s,
	}
}

// The candidate cannot claim a new epoch until the active wire is checked
// again. A transient stall that recovered during dialing needs no switch.
func (s *Stream) tryMove(ctx context.Context, attempt Attempt, verifyDirect bool, ask chan<- chan sshPermit) {
	route, err := s.dial(ctx, attempt)
	if verifyDirect && err == nil && route.Conn != nil && route.Direct {
		err = reserveSSH(ctx, route, s.id)
	}
	m := sshMove{route: route, err: err}
	if err == nil && route.Conn != nil {
		permit := make(chan sshPermit, 1)
		select {
		case ask <- permit:
			p := <-permit
			if p.epoch == 0 {
				// A graceful WSS close can take seconds. Release the move
				// slot now in case the original path fails again.
				go route.Close()
				m.route = Route{}
			} else {
				m.epoch = p.epoch
				m.ack, m.replayed, m.err = resumeSSH(ctx, route.Conn, s.id, p, verifyDirect)
			}
		case <-s.ctx.Done():
			route.Close()
			return
		}
	}
	select {
	case s.move <- m:
	case <-s.ctx.Done():
		if m.route.Conn != nil {
			m.route.Close()
		}
	}
}

// Use progress, not traffic volume, to diagnose a stall. Include variation
// so a long but healthy mainland round trip doesn't trigger a second path.
type sshTiming struct {
	sample, last    time.Time
	sampleSeq       uint64
	mean, deviation time.Duration
	samples         int
}

func (r *sshTiming) observe(ack uint64, now time.Time) time.Duration {
	if r.sample.IsZero() || ack < r.sampleSeq {
		return 0
	}
	elapsed := now.Sub(r.sample)
	r.sample = time.Time{}
	r.last = now
	if r.samples == 0 {
		r.mean, r.deviation = elapsed, elapsed/2
	} else {
		r.deviation = (3*r.deviation + (elapsed - r.mean).Abs()) / 4
		r.mean = (7*r.mean + elapsed) / 8
	}
	r.samples++
	return elapsed
}

func (r *sshTiming) stall() time.Duration {
	floor := 550 * time.Millisecond
	if r.samples < 3 {
		floor = 900 * time.Millisecond
	}
	return min(3*time.Second, max(floor, 3*r.mean+4*r.deviation))
}

// Waiters belong to one recovery dial. A late ticket or interface callback
// cannot wake the next outage or change its backoff.
type pendingDial struct {
	started    time.Time
	responding atomic.Bool
	retries    atomic.Int32
	changed    chan struct{}
}

type Attempt struct {
	// Promote tries the other route while the current one is still serving.
	Direct, Promote bool
	// Lost distinguishes a closed wire from a repair triggered by slow ACKs.
	Lost    bool
	pending *pendingDial
	// Prepare opens an authorized relay or reuses an established ICE pair.
	Prepare bool
	// ReuseOnly avoids buying a second WSS ticket between a direct
	// outage and the scheduled retry of the existing ICE pair.
	ReuseOnly bool
	// Unconfirmed means the last replacement never acknowledged a stream frame.
	Unconfirmed bool
	Latency     time.Duration
	Failures    int
}

// ResponseStarted protects a live authorization response from a late
// interface change. A delayed callback belongs to just this dial.
func (a Attempt) ResponseStarted() {
	if a.pending != nil {
		a.pending.responding.Store(true)
	}
}

// RelayPathChange wakes a TLS handshake stuck on the previous interface.
// The dialer shares this one signal with WaitForRelayRetry.
func (a Attempt) RelayPathChange() <-chan struct{} {
	if a.pending == nil {
		return nil
	}
	return a.pending.changed
}

// WaitForRelayRetry spends the same early retry slots as an ordinary redial,
// but only before a TLS connection can carry the one-use ticket.
func (a Attempt) WaitForRelayRetry(ctx context.Context) bool {
	if a.pending == nil || a.Unconfirmed || ctx.Err() != nil {
		return false
	}
	p := a.pending
	used := p.retries.Load()
	step := min(4, a.Failures+int(used)+1)
	delay := retryDelay(step)
	// Keep the same two-second cadence during a longer outage. A fresh
	// ticket would spend an extra round trip on every reset. Leave the last
	// second for the actual upgrade and recheck ICE on direct outages.
	if step == 4 && (a.Direct || p.started.IsZero() || time.Since(p.started)+delay+time.Second > Grace/3) {
		return false
	}
	if !p.retries.CompareAndSwap(used, used+1) {
		return false
	}
	// Without another ticket round trip, an immediate TLS failure would
	// otherwise increase the dial rate precisely when the coordinator is slow.
	if step == 1 && !p.started.IsZero() {
		delay += min(time.Since(p.started), 500*time.Millisecond)
	}
	select {
	case <-ctx.Done():
		return false
	case <-p.changed:
	case <-time.After(delay):
	}
	return ctx.Err() == nil
}

func retryDelay(step int) time.Duration { return 125 * time.Millisecond << step }

// HeadStart bounds the delay before trying a second route during recovery.
func (a Attempt) HeadStart() time.Duration {
	if a.Direct && a.Unconfirmed && !a.Promote {
		// A new channel on the same ICE pair can complete the handshake
		// but black-hole every stream frame. Let one slow WSS dial finish.
		// A failed ticket still wakes the fallback immediately.
		return Grace/3 - time.Second
	}
	return min(600*time.Millisecond, max(300*time.Millisecond, 2*a.Latency))
}

const relaySampleLifetime = 2 * time.Minute

// Compare actual SSH ACKs, not STUN pings. Without recent relay samples
// measure degradation from the session's own healthy direct path.
type relayHistory struct {
	mean, best, latest            time.Duration
	measured, firstSlow, lastSlow time.Time
	acceptBy, retryAfter          time.Time
	directBaseline                bool
	good                          int
}

func (h *relayHistory) record(now time.Time, elapsed time.Duration) {
	if elapsed == 0 || now.Before(h.retryAfter) {
		return
	}
	const slowLimit = 700 * time.Millisecond
	if !h.directBaseline && (h.mean == 0 || now.Sub(h.measured) >= relaySampleLifetime) {
		// Old relay measurements cannot trigger a switch. After an unsuccessful
		// probe or a short relay visit require three new fast ACKs within six
		// seconds. Continuous slowness cannot re-arm the probe.
		if elapsed > slowLimit/3 {
			*h = relayHistory{}
			return
		}
		if h.mean != 0 || h.good == 0 || now.Sub(h.measured) > 6*time.Second {
			*h = relayHistory{measured: now, best: elapsed}
		}
		h.best = min(h.best, elapsed)
		h.good++
		h.directBaseline = h.good >= 3
		return
	}
	threshold := max(320*time.Millisecond, 2*h.mean)
	if h.directBaseline {
		if h.best == 0 || elapsed < h.best {
			h.best = elapsed
		}
		threshold = min(slowLimit, max(380*time.Millisecond, 3*h.best))
	}
	if elapsed <= threshold {
		h.lastSlow = time.Time{}
		h.good++
		if h.good >= 3 {
			h.firstSlow = time.Time{}
		}
		return
	}
	h.good, h.lastSlow, h.latest = 0, now, elapsed
	if now.Sub(h.firstSlow) > 6*time.Second {
		h.firstSlow = now
	}
}

func (h *relayHistory) faster(now time.Time) bool {
	return h.lastSlow.Sub(h.firstSlow) >= time.Second &&
		now.Sub(h.lastSlow) < time.Second && (h.directBaseline || now.Sub(h.measured) < relaySampleLifetime)
}

type sshSchedule struct {
	next time.Time
	now  time.Time
}

func (s *sshSchedule) due(t time.Time) bool {
	if t.IsZero() {
		return false
	}
	if !t.After(s.now) {
		return true
	}
	if s.next.IsZero() || t.Before(s.next) {
		s.next = t
	}
	return false
}

func (s *sshSchedule) tick(timer *time.Timer) <-chan time.Time {
	if s.next.IsZero() {
		return nil
	}
	timer.Reset(time.Until(s.next))
	return timer.C
}

// Stop background attempts after a quiet interval. ICE readiness and new
// application traffic re-arm them. Failed direct paths have a separate holdoff.
type sshRecovery struct {
	pending                                             *pendingDial
	latency                                             sshTiming
	relay                                               relayHistory
	outage, retry, throttled, promote, probe, lastWrite time.Time
	holdUntil, relayRead                                time.Time
	recheckDial                                         time.Time
	hold                                                time.Duration
	failures                                            int
	moving, upgrading, recheckICE                       bool
	unconfirmed, retriedOnChange                        bool
}

// A new handshake alone does not prove the byte stream works. Keep the
// original grace deadline across replacements until a cumulative ACK advances.
func (r *sshRecovery) interrupt(now time.Time) {
	if r.outage.IsZero() {
		r.outage = now
	}
}

func (r *sshRecovery) progress() {
	r.outage, r.retry = time.Time{}, time.Time{}
	r.recheckDial = time.Time{}
	r.failures = 0
	r.unconfirmed = false
	r.retriedOnChange = false
}

// One hint per outage. A dial on the previous interface can still return a
// route or a refusal. Give it time to finish and only reconsider it if the
// wire is gone and we haven't granted permission to claim an epoch.
func (r *sshRecovery) pathChanged(deadline, now time.Time, pending bool) {
	if r.retriedOnChange || r.throttled.After(now) ||
		!deadline.After(now) || !deadline.Equal(r.outage.Add(Grace)) {
		return
	}
	if r.moving && !r.upgrading && pending {
		r.recheckDial = now.Add(time.Second)
		if r.pending != nil {
			select {
			case r.pending.changed <- struct{}{}:
			default:
			}
		}
	} else if !r.moving && r.retry.After(now) {
		r.retry = time.Time{}
	} else {
		return
	}
	r.retriedOnChange = true
}

// A relay ACK can be behind a burst of inbound file data when bandwidth
// suddenly drops. Only new payload buys time, and never more than one short
// extra interval. A broken uplink must still recover during a live download.
func (r *sshRecovery) stallAt(waiting time.Time) time.Time {
	delay := r.latency.stall()
	return waiting.Add(delay + min(max(0, r.relayRead.Sub(waiting)), delay, 600*time.Millisecond))
}

func (r *sshRecovery) next(s *sshSchedule, direct, lost bool, deadline time.Time, relayReady bool) bool {
	if r.moving {
		return false
	}
	failed := lost || s.due(deadline)
	upgrade := !failed && ((!direct && s.due(r.promote)) || (direct && !relayReady && r.relay.faster(s.now)))
	if !failed && !upgrade {
		return false
	}
	if !r.throttled.IsZero() && !s.due(r.throttled) {
		return false
	}
	if failed && !r.retry.IsZero() && !s.due(r.retry) {
		return false
	}
	r.moving, r.upgrading = true, upgrade
	if direct && upgrade {
		// Before claiming the stream, require the entire candidate setup
		// (ticket, pairing and peer readiness) to beat the slow ACK by 25%.
		r.relay.acceptBy = s.now.Add(3 * r.relay.latest / 4)
	}
	return true
}

func (r *sshRecovery) backoff(now time.Time) {
	if r.upgrading {
		r.relay = relayHistory{retryAfter: now.Add(time.Minute)}
		r.promote = time.Time{}
		// ICE can reconnect before its ordered data channel recovers.
		// Allow one more try after a readiness event. Ordinary failed
		// promotions still wait for the next event or the quiet backoff.
		if r.recheckICE {
			r.recheckICE = false
			r.promote = now.Add(1250 * time.Millisecond)
		} else if now.Sub(r.lastWrite) < time.Minute {
			r.promote = now.Add(45 * time.Second)
		}
	} else {
		r.failures = min(r.failures+1, 4)
		r.retry = now.Add(retryDelay(r.failures))
	}
}

func (r *sshRecovery) switched(now time.Time, wasDirect, canPromote bool) {
	slowDirect := wasDirect && r.upgrading
	r.unconfirmed = true
	r.recheckICE = false
	r.relay = relayHistory{}
	if !wasDirect && !canPromote && r.latency.samples >= 3 {
		r.relay = relayHistory{mean: r.latency.mean, measured: r.latency.last}
	}
	r.latency = sshTiming{}
	r.relayRead = time.Time{}
	r.promote, r.probe = time.Time{}, time.Time{}
	r.upgrading = false
	if !r.outage.IsZero() {
		// Even an immediately broken replacement pays the normal retry delay.
		r.backoff(now)
	}
	if !canPromote {
		return
	}
	if wasDirect {
		if now.Sub(r.holdUntil) > time.Minute {
			r.hold = 0
		}
		r.hold = min(time.Minute, max(5*time.Second, 2*r.hold))
		if slowDirect {
			r.hold = max(r.hold, 30*time.Second)
		}
		r.holdUntil = now.Add(r.hold)
	}
	r.promote = now.Add(time.Second)
	if r.holdUntil.After(r.promote) {
		r.promote = r.holdUntil
	}
}

// run exclusively owns the send window, receive cursor, and path generation.
// The receiver accepts data once into a bounded FIFO that survives wire changes.
func (s *Stream) run(route Route, want chan<- int, fromApp <-chan []byte, toApp chan<- []byte, appClosing <-chan struct{}) bool {
	wire := startSSHWire(route)
	defer func() {
		if wire != nil {
			wire.retire()
		}
	}()
	direct := route.Direct
	var tx sshQueue
	var recv, epoch uint64
	var delivery []byte
	var ackAt, finishBy time.Time
	var starting bool
	advertise := s.standby && s.dial == nil
	standby := standbyState{mobile: runtime.GOOS == "ios"}
	defer standby.discard()
	var recovery sshRecovery
	var cancelDial context.CancelFunc // only until permission to claim the next epoch
	var suspended bool
	recovery.relay.directBaseline = direct && s.dial != nil && !s.relayOnly
	ask := make(chan chan sshPermit)
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	if !s.relayOnly && !direct && s.dial != nil {
		recovery.promote = time.Now().Add(400 * time.Millisecond)
	}
	for {
		if s.ctx.Err() != nil {
			return false
		}
		clock := sshSchedule{now: time.Now()}
		if (s.dial == nil || standby.mobile) && standby.activity.Unix() > s.lastTraffic.Load() {
			s.lastTraffic.Store(standby.activity.Unix())
		}
		closing := !finishBy.IsZero()
		if closing && (wire == nil || clock.due(finishBy)) {
			return false
		}
		if s.dial != nil && s.suspended.Load() != suspended {
			suspended = !suspended
			if cancelDial != nil {
				cancelDial()
				cancelDial = nil
			}
			standby.discard()
			// The deadlines below were set by a clock the freeze stopped
			// watching. Coming back starts one ordinary outage from now.
			recovery.progress()
			recovery.probe, recovery.promote = time.Time{}, time.Time{}
			s.setRecovery(nil)
			if suspended && wire != nil && !closing {
				// Say so while this process still can. A wire that only
				// looks alive keeps the peer writing into a frozen socket.
				wire.retire()
				wire = nil
			}
			if !suspended && wire == nil {
				recovery.interrupt(clock.now)
			}
		}
		if s.dial != nil && wire != nil && len(tx.pending) != 0 {
			// A previous ACK-only write can itself be blocked. Start
			// detecting a stall as soon as there is input to send, even
			// if the writer has not yet accepted that input.
			if tx.waiting.IsZero() {
				tx.waiting = clock.now
			}
			recovery.interrupt(tx.waiting)
		}
		// Nothing reads a held stream. Its peer is expected back on a new
		// wire long after an ordinary outage would have ended the session.
		held := s.holdFor > 0 && wire == nil && !closing
		grace := Grace
		if held {
			grace = s.holdFor
		}
		if !recovery.outage.IsZero() && clock.due(recovery.outage.Add(grace)) {
			return false
		}
		var ready <-chan struct{}
		if s.dial == nil && !closing && wire != nil {
			ready = s.ready
			s.reportBacklog(&clock, &tx, recovery.latency.mean, wire.window.rtt)
		}
		if !closing && s.dial != nil && !suspended {
			if clock.due(recovery.recheckDial) {
				recovery.recheckDial = time.Time{}
				if wire == nil && cancelDial != nil && recovery.pending != nil && !recovery.pending.responding.Load() {
					cancelDial()
					cancelDial = nil
				}
			}
			standby.maintain(s, &clock, &recovery, direct, wire != nil)
			upgrade := standby.preferRelay(clock.now, &recovery, wire, recv) || standby.readyDirect(clock.now, &recovery, wire)
			if upgrade || standby.needed(&clock, &recovery, wire, &tx, recv) {
				p := standby.standbyRoute
				standby.standbyRoute = standbyRoute{}
				recovery.moving, recovery.upgrading = true, upgrade
				if !upgrade {
					recovery.interrupt(clock.now)
					deadline := recovery.outage.Add(Grace)
					s.setRecovery(&deadline)
				}
				epoch++
				early := tx.replayPrefix()
				go s.activate(p, epoch, recv, early)
			} else if recovery.next(&clock, direct, wire == nil,
				standby.coldDeadline(&recovery, wire, clock.now, tx.waiting), standby.route.Conn != nil) {
				standby.discard()
				attempt := Attempt{
					Direct: direct, Promote: recovery.upgrading, Lost: wire == nil,
					Latency: recovery.latency.mean, Unconfirmed: recovery.unconfirmed, Failures: recovery.failures,
				}
				// A slow-ACK repair can lose its wire while already dialing.
				if !attempt.Promote {
					attempt.pending = &pendingDial{started: clock.now, changed: make(chan struct{}, 1)}
				}
				recovery.pending = attempt.pending
				budget := Grace / 3
				if attempt.Promote {
					budget = 3500 * time.Millisecond
				} else {
					deadline := recovery.outage.Add(Grace)
					s.setRecovery(&deadline)
				}
				ctx, cancel := context.WithTimeout(s.ctx, budget)
				cancelDial = cancel
				verifyDirect := attempt.Promote && !direct && standby.capable
				go func() {
					defer cancel()
					s.tryMove(ctx, attempt, verifyDirect, ask)
				}()
			}
			if !recovery.moving {
				ready = s.ready
			}
			if standby.mobile && standby.capable {
				standby.mobileProbe.check(&clock, &tx, &recovery, wire)
			}
			if wire != nil && len(tx.pending) == 0 && clock.due(recovery.probe) {
				tx.push(nil)
				recovery.probe = time.Time{}
			}
		}

		var incoming <-chan sshFrame
		var outgoing chan<- sshBatch
		var receive chan<- []byte
		var input chan<- int
		batch := sshBatch{count: 1}
		next := &batch.frames[0]
		// The replay window is for in-flight bytes. Reading a full window
		// ahead of a slow writer would defeat transport backpressure and
		// bury interactive SSH forwards under up to 2 MiB of unsent data.
		unsent := tx.sent-tx.acked < uint64(len(tx.pending))
		writable := wire != nil && (direct || wire.window.writable())
		limit := 1
		if writable && !direct {
			limit = wire.window.batch()
		}
		// Limit each read to available credit. Never wait for more data
		// to fill a batch or collect multiple small interactive writes.
		if writable && !unsent && len(tx.pending) < Window && fromApp != nil {
			input = want
			limit = min(limit, Window-len(tx.pending))
		} else if held && fromApp != nil {
			input = want
			limit = relayBatch
		}
		if delivery != nil {
			receive = toApp
		}
		if wire != nil {
			if delivery == nil {
				incoming = wire.in
			}
			switch {
			case advertise || starting: // capability on open, commit ACK on resume
				outgoing = wire.out
			case unsent && writable:
				batch.count = copy(batch.frames[:limit], tx.pending[tx.sent-tx.acked:])
				outgoing = wire.out
			case !unsent && fromApp == nil:
				next.seq = sshFinish
				outgoing = wire.out
			// Both peers may be credit-limited. Never gate ACKs on data.
			case clock.due(ackAt):
				outgoing = wire.out
			}
			if !advertise {
				for i := range batch.count {
					batch.frames[i].ack = recv
				}
			}
		}
		select {
		case <-s.ctx.Done():
			return false
		case <-clock.tick(timer):
			continue
		case out := <-standby.preparing:
			standby.received(out, time.Now(), &recovery)
		case sent := <-standby.backlog:
			standby.noteBacklog(time.Now(), sent, recv, direct, &recovery)
		case <-standby.reply:
			standby.discard()
			standby.retry = time.Now().Add(2 * time.Second)
		case <-appClosing:
			// The input worker can be blocked behind a full window. Bound
			// the drain independently, but still forward its last bytes
			// before sending FIN on a healthy wire.
			finishBy = time.Now().Add(finishWait)
			appClosing = nil
		case deadline := <-s.pathChanged:
			recovery.pathChanged(deadline, time.Now(), wire == nil && cancelDial != nil)
		case <-s.lifecycle:
		case <-s.interrupted:
			if direct && wire != nil && !closing && len(tx.pending) == 0 {
				recovery.probe = time.Now()
			}
		case <-ready:
			if s.dial != nil && !direct && !s.relayOnly {
				recovery.recheckICE = true
				recovery.promote = time.Now()
				if recovery.promote.Before(recovery.holdUntil) {
					recovery.promote = recovery.holdUntil
				}
			}
		case input <- limit * Payload:
		case data, ok := <-fromApp:
			if !ok {
				if !closing {
					finishBy = time.Now().Add(finishWait)
				}
				fromApp, appClosing = nil, nil
				continue
			}
			if held {
				if !tx.hold(data) {
					return false
				}
				continue
			}
			now := time.Now()
			standby.traffic(now, recovery.lastWrite, len(data))
			for len(data) > 0 {
				n := min(Payload, len(data))
				tx.push(data[:n])
				data = data[n:]
			}
			recovery.probe = time.Time{}
			recovery.lastWrite = now
			if !s.relayOnly && s.dial != nil && !direct && recovery.promote.IsZero() {
				recovery.promote = recovery.lastWrite.Add(time.Second)
			}
		case receive <- delivery:
			delivery = nil
		case outgoing <- batch:
			if advertise {
				advertise = false
				continue // still owe a real ACK if data arrived during open
			}
			if next.seq == sshFinish {
				// The writer owns the final write and closes the wire.
				_ = wire.SetWriteDeadline(finishBy)
				close(wire.done)
				wire = nil
				return false
			}
			now := time.Now()
			if next.seq > 0 && tx.sent == tx.acked {
				recovery.latency.sample, recovery.latency.sampleSeq = now, next.seq
			}
			if !direct && next.seq > 0 {
				for _, f := range batch.frames[:batch.count] {
					wire.window.sent(now, len(f.data))
				}
			}
			tx.dispatched(batch.frames[batch.count-1].seq, now)
			starting = false
			ackAt = time.Time{}
		case f, ok := <-incoming:
			now := time.Now()
			if !ok {
				wire.retire()
				wire = nil
				recovery.interrupt(now)
				s.detached.Store(s.holdFor > 0)
				continue
			}
			if s.standby && s.dial != nil && epoch == 0 && recv == 0 && tx.acked == 0 && f.seq == 0 && f.ack == 0 {
				standby.capable = true
			}
			// The request can be acknowledged before its response is ready.
			// Probe once after an actual write drains, even if all we saw
			// was its ACK. Never re-arm from a probe's own empty ACK.
			wroteData := len(tx.pending) != 0 && len(tx.pending[len(tx.pending)-1].data) != 0
			if f.ack > tx.acked {
				if !direct {
					// Never credit bytes that only crossed the previous wire.
					count := min(f.ack, tx.sent) - tx.acked
					wire.window.confirm(now, tx.pending[:count], recovery.latency.sample)
				}
				recovery.progress()
				s.setRecovery(nil)
				if !recovery.upgrading && cancelDial != nil {
					// Progress on the original path releases the dial slot for
					// another outage. Never interrupt an in-flight epoch claim.
					cancelDial()
					cancelDial = nil
				}
			}
			if !tx.advance(f.ack, now) {
				return false
			}
			elapsed := recovery.latency.observe(f.ack, now)
			if direct && s.dial != nil && !now.Before(wire.flowingUntil) {
				recovery.relay.record(now, elapsed)
			}
			if f.seq == sshFinish {
				return true
			}
			if s.dial != nil && wroteData && len(tx.pending) == 0 {
				recovery.probe = standby.afterWrite(now)
			}
			if f.seq == 0 {
				continue
			}
			if f.seq > recv+1 {
				return false
			}
			if f.seq == recv+1 {
				recv++
				if len(f.data) > 0 {
					delivery = f.data
					if direct && s.dial != nil {
						wire.notePayload(now, len(f.data))
					}
					standby.traffic(now, standby.lastRead, len(f.data))
					standby.lastRead = now
					if !direct {
						recovery.relayRead = now
					}
					// A passive viewer may never type another key. Don't push
					// an armed deadline out as more frames arrive.
					if s.dial != nil && recovery.probe.IsZero() && len(tx.pending) == 0 {
						recovery.probe = now.Add(time.Second)
					}
				}
			}
			if ackAt.IsZero() {
				ackAt = now.Add(sshAckDelay)
			}
		case permit := <-ask:
			recovery.recheckDial = time.Time{}
			// The peer may already have seen a lost commit, so never reuse an epoch.
			now := time.Now()
			deadline := standby.coldDeadline(&recovery, wire, now, tx.waiting)
			recovered := wire != nil && (deadline.IsZero() || now.Before(deadline))
			recoveredDirect := recovery.upgrading && direct && recovered &&
				(!recovery.relay.faster(now) || now.After(recovery.relay.acceptBy))
			if closing || cancelDial == nil || (!recovery.upgrading && recovered) || recoveredDirect {
				permit <- sshPermit{}
			} else {
				epoch++
				p := sshPermit{epoch: epoch, ack: recv}
				if standby.capable && !recovery.upgrading {
					p.early = tx.replayPrefix()
				}
				permit <- p
			}
			cancelDial = nil
		case m := <-s.move:
			now := time.Now()
			recovery.recheckDial = time.Time{}
			cancelDial = nil
			recovery.moving = false
			if pending := recovery.pending; pending != nil {
				// Each retry before the upgrade replaced a full ticket + dial.
				recovery.failures = min(4, recovery.failures+int(pending.retries.Load()))
				recovery.pending = nil
			}
			if m.err != nil || m.route.Conn == nil {
				if m.route.Conn != nil {
					go m.route.Close()
				}
				if errors.Is(m.err, ErrRefused) {
					return false
				}
				if m.epoch != 0 && wire != nil && len(tx.pending) == 0 {
					// The peer may have committed before its reply was lost.
					// Verify the old wire once, even if the viewer is idle.
					recovery.probe = now
				}
				if m.prepared {
					standby.retry = now.Add(5 * time.Second)
					if recovery.upgrading {
						recovery.backoff(now)
						recovery.upgrading = false
					}
				} else if recovery.upgrading || !recovery.outage.IsZero() {
					recovery.backoff(now)
				}
				if errors.Is(m.err, ErrBusy) {
					recovery.throttled = now.Add(Grace)
				}
				continue
			}
			if (s.dial == nil && m.epoch <= epoch) || m.ack > tx.highest || closing || suspended {
				go m.route.Close()
				continue
			}
			if wire != nil {
				wire.retire()
			}
			epoch = m.epoch
			// A cold replacement can succeed while a previous standby has
			// silently vanished. It must not occupy the listener's only slot.
			if lease := s.reserved.Swap(nil); lease != nil {
				lease.cancel()
			}
			advertise = false
			standby.retry, standby.lastRead = time.Time{}, time.Time{}
			standby.commitRTT = m.commitRTT
			// A commit can acknowledge the previous claim's replay prefix
			// even when every replacement drops all post-handshake traffic.
			// Trim those bytes, but let only an advancing in-band ACK clear
			// the dialer's outage deadline and retry budget.
			if s.dial == nil {
				recovery.progress()
				s.setRecovery(nil)
			}
			tx.advance(m.ack, now)
			tx.sent = tx.acked
			tx.waiting = time.Time{}
			tx.lastSent = time.Time{}
			starting = s.dial == nil
			if !starting {
				recovery.switched(now, direct, !m.route.Direct && !s.relayOnly)
				if len(tx.pending) == 0 {
					// The resume ACK covers only the old wire. Verify a new
					// sequence on this wire even after an idle promotion.
					tx.push(nil)
				}
			}
			if m.route.Activated != nil {
				m.route.Activated()
			}
			wire = startSSHWire(m.route)
			s.detached.Store(false)
			wire.window.resuming = s.dial == nil && !m.route.Direct
			if m.replayed > tx.acked {
				tx.sent = m.replayed
				tx.lastSent = now
				if !m.route.Direct {
					for _, f := range tx.pending[:tx.sent-tx.acked] {
						wire.window.sent(now, len(f.data))
					}
				}
			}
			direct = m.route.Direct
		}
	}
}
