package tunnel

import (
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/webrtc/v4"
)

const (
	// Enough to measure an unknown path in one round trip.
	sshFirstWindow = 2 * p2pChunk
	// What may leave at once after a pause: about one agent screenshot. Half of
	// it is the association's congestion window floor (newPeerConnection).
	sshBurstWindow = 128 << 10
	sshMaxWindow   = 768 << 10
	// A measured speed is not trusted for longer than this without traffic.
	sshSpeedTTL = 5 * time.Minute
)

type sendQueue interface {
	BufferedAmount() uint64
	SetBufferedAmountLowThreshold(uint64)
}

// Multiple interactive forwards can share one SSH stream. Bound the bytes
// queued ahead of them using the rate at which this channel actually drains.
// After a pause, send the next burst at the speed the path showed before.
// Probing again would cost every agent screenshot several round trips.
// The SCTP association still handles congestion control and retransmission.
type sshSendWindow struct {
	avc     atomic.Int32
	measure func() (time.Duration, bool)

	mu    sync.Mutex // The writer and the acknowledgement callback.
	rtt   time.Duration
	high  uint64
	rate  float64   // Bytes per second the path carries. Zero until measured.
	next  time.Time // When the paced writer may continue.
	sent  uint64    // Bytes handed to the channel so far.
	acked uint64
	moved time.Time // The last acknowledgement, or the start of a burst.
	began time.Time // The first and the last write of this burst.
	wrote time.Time
	held  bool // The window held back a write of this burst.

	// A round starts when the window holds back a write. It ends when all
	// bytes before that write are acknowledged, and then adjusts high.
	round, roundFrom uint64
	roundAt          time.Time

	// A train is most of what was in flight at one acknowledgement. The rest
	// arrive at the speed of the slowest hop, even if a small window leaves
	// the path idle for most of the round trip.
	train, trainFrom uint64
	trainAt          time.Time
	opening          bool // The first train of a burst.
}

// BeginScreenAVC is scoped to a local, opt-in Windows H.264 SSH command.
// SSH sessions may overlap on one connection. They share one allowance.
func (c *dcConn) BeginScreenAVC() func() {
	if c.window == nil {
		return func() {}
	}
	c.window.avc.Add(1)
	return sync.OnceFunc(func() { c.window.avc.Add(-1) })
}

// A scene change can span several normal windows. Keep room for one
// burst on a long path with demonstrated delivery, without increasing
// the estimator itself. Return to normal on a stall or session end.
func (w *sshSendWindow) budget() uint64 {
	if w.avc.Load() > 0 && w.rtt >= 40*time.Millisecond && w.high >= 2*p2pChunk {
		return max(w.high, min(4*w.high, 160<<10))
	}
	return w.high
}

func newSSHSendWindow(dc *webrtc.DataChannel) *sshSendWindow {
	w := &sshSendWindow{rtt: 70 * time.Millisecond, high: sshFirstWindow}
	if s := dc.Transport(); s != nil && s.Transport() != nil && s.Transport().ICETransport() != nil {
		ice := s.Transport().ICETransport()
		w.measure = func() (time.Duration, bool) {
			stats, ok := ice.GetSelectedCandidatePairStats()
			return time.Duration(stats.CurrentRoundTripTime * float64(time.Second)), ok && stats.CurrentRoundTripTime > 0
		}
		w.refreshRTT()
	}
	return w
}

func (w *sshSendWindow) refreshRTT() {
	if w.measure == nil {
		return
	}
	if rtt, ok := w.measure(); ok {
		w.rtt = min(600*time.Millisecond, rtt)
	}
}

// Budget about one round trip in flight, plus a little room for
// delayed acknowledgements and waiting for the low-water signal.
func (w *sshSendWindow) target() time.Duration { return w.rtt + max(3*time.Millisecond, w.rtt/3) }

// Stay slightly ahead of the path, or a faster one would never show. The
// floor lets the window recover from one misleading measurement.
func (w *sshSendWindow) pace() float64 {
	return max(1.25*w.rate, float64(min(w.high, sshBurstWindow/2))/w.rtt.Seconds())
}

// admit returns how long the next write has to wait, or zero. An
// acknowledgement can end a wait for the window early.
func (w *sshSendWindow) admit(now time.Time, queued uint64) time.Duration {
	w.mu.Lock()
	defer w.mu.Unlock()
	quiet := now.Sub(w.moved)
	switch {
	case queued == 0:
		if quiet >= time.Second {
			w.refreshRTT()
		}
		if quiet >= sshSpeedTTL {
			w.high, w.rate = sshFirstWindow, 0
		}
		w.began, w.moved, w.acked = now, now, w.sent
		w.round, w.train, w.held = 0, 0, false
	case quiet >= max(time.Second, 3*w.rtt):
		// Nothing gets through. The path may have become much slower.
		w.high, w.rate, w.moved = p2pChunk, 0, now
		w.round, w.train = 0, 0
	}
	if queued > w.budget() {
		w.held = true
		if w.round == 0 {
			w.round, w.roundFrom, w.roundAt = w.sent, w.acked, now
		}
		return time.Second
	}
	// Leave shorter waits to the next chunk. Timers are not that precise.
	if wait := w.next.Sub(now); w.rate > 0 && wait >= 2*time.Millisecond {
		return wait
	}
	return 0
}

// sentBytes runs after n more bytes have joined the queue.
func (w *sshSendWindow) sentBytes(dc sendQueue, n int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	w.sent += uint64(n)
	w.wrote = now
	if w.rate > 0 {
		if w.next.Before(now) {
			w.next = now
		}
		w.next = w.next.Add(time.Duration(float64(n) / w.pace() * float64(time.Second)))
	}
	w.arm(dc)
}

// arm requests a callback for the next acknowledgement. One can arrive while
// the threshold changes, and a threshold above the queue would never fire.
func (w *sshSendWindow) arm(dc sendQueue) {
	for {
		queued := dc.BufferedAmount()
		if queued == 0 {
			return
		}
		dc.SetBufferedAmountLowThreshold(queued - 1)
		if dc.BufferedAmount() >= queued {
			return
		}
	}
}

// limit is the highest speed worth learning: a whole burst leaves within a
// fraction of the round trip. Acknowledgements that arrive bunched after a
// pause in the radio would otherwise show an absurd one.
func (w *sshSendWindow) limit() float64 { return 5 * sshBurstWindow / w.rtt.Seconds() }

// acknowledged runs on the SCTP reader and reports whether a writer that waits
// for the window can continue. It must not write or block.
func (w *sshSendWindow) acknowledged(dc sendQueue) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	queued := dc.BufferedAmount()
	w.observe(time.Now(), queued)
	w.arm(dc)
	return queued <= w.budget()*9/10
}

func (w *sshSendWindow) observe(now time.Time, queued uint64) {
	// The callback can run before sentBytes has counted a write.
	if queued >= w.sent || w.sent-queued <= w.acked {
		return
	}
	first := !w.moved.After(w.began)
	w.acked, w.moved = w.sent-queued, now
	if w.round > 0 && w.acked >= w.round {
		w.finishRound(max(now.Sub(w.roundAt), time.Millisecond))
	}
	switch {
	case w.train == 0 && queued >= p2pChunk/2:
		w.train, w.trainFrom, w.trainAt, w.opening = w.acked+queued*4/5, w.acked, now, first
	case w.train > 0 && w.acked >= w.train:
		w.finishTrain(max(now.Sub(w.trainAt), time.Millisecond))
	}
}

func (w *sshSendWindow) finishRound(took time.Duration) {
	delivered := w.acked - w.roundFrom
	estimate := uint64(float64(delivered) * float64(w.target()) / float64(took))
	estimate += min(p2pChunk/2, estimate/8)
	keep := w.high / 2
	if took <= w.target() {
		keep = w.high // The window was the limit, not the path.
	}
	w.high = min(sshMaxWindow, 2*w.high, max(p2pChunk, keep, estimate))
	w.round = 0
}

func (w *sshSendWindow) finishTrain(took time.Duration) {
	rate := min(w.limit(), float64(w.acked-w.trainFrom)/took.Seconds())
	switch {
	case w.rate == 0:
		w.rate = rate
	case rate >= .9*w.pace():
		// The path kept up. Offer it twice as much next time.
		w.rate = min(w.limit(), max(rate, 2*w.rate))
	case rate > w.rate:
		w.rate = rate
	case w.opening && (w.held || w.wrote.Sub(w.began) < took*4/5):
		// Only a burst that left faster than it arrived, or had to wait for the
		// window, shows a slower path. Otherwise there was little to send.
		w.rate = max(rate, w.rate/2)
	}
	if w.opening {
		w.high = min(sshBurstWindow, max(p2pChunk, uint64(w.rate*w.target().Seconds())))
	}
	w.train = 0
}

func (c *dcConn) wakeWriter() {
	select {
	case c.low <- struct{}{}:
	default:
	}
}

// Pion writes are non-blocking. A deadline must also interrupt our own wait
// for queue space, even when another goroutine changes it during the wait.
func (c *dcConn) waitWritable() error {
	for {
		select {
		case <-c.closed:
			return net.ErrClosed
		default:
		}
		wait := time.Second
		if deadline := c.writeBy.Load(); deadline != nil {
			wait = min(wait, time.Until(*deadline))
			if wait <= 0 {
				return os.ErrDeadlineExceeded
			}
		}
		var hold time.Duration
		if queued := c.dc.BufferedAmount(); c.window != nil {
			hold = c.window.admit(time.Now(), queued)
		} else if queued > p2pHighWater {
			hold = wait
		}
		if hold == 0 {
			return nil
		}
		select {
		case <-c.low:
		case <-c.closed:
			return net.ErrClosed
		case <-time.After(min(wait, hold)):
		}
	}
}
