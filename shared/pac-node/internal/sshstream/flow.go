package sshstream

import "time"

// WSS writes may complete long before the relay delivers the bytes. Bound
// the data ahead of interactive forwards using actual cumulative stream ACKs.
// Direct data channels already have their own buffered-amount flow control.
// The window belongs to one physical wire and starts over after a handoff.
type relayWindow struct {
	flight, delivered, high int
	start                   time.Time
	rtt                     time.Duration
	resuming                bool // first downlink window on a replacement relay only
}

const initialCredit = 4 * Payload

func (w *relayWindow) writable() bool { return w.flight <= w.high }

func (w *relayWindow) sent(now time.Time, size int) {
	if w.flight == 0 && (w.start.IsZero() || now.Sub(w.start) >= time.Second) {
		w.start, w.delivered, w.high = now, 0, initialCredit
	}
	w.flight += size
}

func (w *relayWindow) confirm(now time.Time, frames []sshFrame, sample time.Time) {
	if !sample.IsZero() {
		// Queuing delay must not inflate the target under load.
		rtt := max(sshAckDelay, now.Sub(sample))
		if w.rtt == 0 || rtt < w.rtt {
			w.rtt = rtt
		}
	}
	before := w.delivered
	for _, f := range frames {
		w.flight -= len(f.data)
		w.delivered += len(f.data)
	}
	elapsed := now.Sub(w.start)
	// A fast link can drain several frames within one delayed ACK. Allow
	// an early ramp without waiting another full RTT for each increase.
	// A late cumulative ACK after a long pause is not a throughput sample.
	early := elapsed <= 2*(w.rtt+sshAckDelay)
	if w.resuming && early && w.flight > 0 && w.delivered < 3*Payload {
		// Wait for a representative sample. Until then each ACK only
		// releases its own byte count. A late ACK still reduces credit.
		return
	}
	initial := w.resuming
	w.resuming = false
	if early && w.delivered >= 3*Payload {
		batch := w.delivered - before
		estimate := 0
		if initial && before > 0 {
			// Startup ACKs can be split across several messages. Use the
			// observed delivery time after propagation, not just the last
			// part. Cap this less certain sample at four initial windows.
			transfer := max(2*sshAckDelay, elapsed-w.rtt+sshAckDelay)
			estimate = min(4*initialCredit, int(float64(w.delivered)*float64(w.rtt+w.rtt/2)/float64(transfer)))
		} else if batch >= 3*Payload {
			estimate = batch * int(min(w.rtt, 200*time.Millisecond)/sshAckDelay+4)
		}
		if estimate > w.high {
			w.high = min(Window*Payload, 8*w.high, estimate)
			w.start, w.delivered = now, 0
			return
		}
	}
	if elapsed < max(2*sshAckDelay, w.rtt) {
		return
	}
	// Leave room for delayed ACKs. Grow quickly on a fast path but only
	// shrink a full window: a small command is not a bandwidth measurement.
	target := w.rtt + max(sshAckDelay, w.rtt/2)
	budget := int(float64(w.delivered) * float64(target) / float64(elapsed))
	if budget >= w.high {
		w.high = min(Window*Payload, 4*w.high, budget*3/2+Payload)
	} else if w.flight+w.delivered >= w.high {
		w.high = min(Window*Payload, max(2*Payload, w.high/2, budget+Payload))
	}
	w.start, w.delivered = now, 0
}

func (w *relayWindow) batch() int {
	if w.high == 0 {
		return relayBatch
	}
	return min(relayBatch, 1+(w.high-w.flight)/Payload)
}
