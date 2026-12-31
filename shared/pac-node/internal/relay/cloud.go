package relay

import (
	"context"
	"errors"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

const regionalSlot = 2

type Wakeups [regionalSlot + 1]chan os.Signal

func newWakeups() Wakeups {
	var wake Wakeups
	for i := range wake {
		wake[i] = make(chan os.Signal, 1)
	}
	return wake
}

// An unused offer is renewed this often. The relay closes it with "going away" when the
// time is up; an older relay that ignores the request does so after three minutes.
const cloudStandby = time.Hour

// The two slots stay half an hour apart even after either is used and refilled.
// Anchor to startup, not the wall clock, so unrelated machines do not renew in sync.
func standbyWindow(slot int, elapsed time.Duration) time.Duration {
	offset := time.Duration(slot) * cloudStandby / 2
	if slot == regionalSlot { // Keep the regional offer clear of both global renewals.
		offset = cloudStandby / 4
	}
	left := cloudStandby - (elapsed+offset)%cloudStandby
	if left < time.Minute {
		return cloudStandby
	}
	return left
}

// Cloud maintains two outstanding offers. The only permitted destination is
// loopback sshd, never an address provided by a client or by the gateway.
func Cloud(ctx context.Context, base, serverID, token string, wake Wakeups) error {
	ctl, err := newControl(base, token)
	if err != nil || serverID == "" {
		return errInvalid
	}
	return runCloud(ctx, ctl, serverID, wake, func(ctx context.Context) (net.Conn, error) {
		return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, "tcp", "127.0.0.1:22")
	})
}

// A silent outage can strand all of a dual-stack machine's existing IPv6
// sockets together. Keep the system's normal choice for the primary and
// regional offers. Give the second global offer a separate ticket pool and
// try IPv4 first there. Never race or replay a ticket or WebSocket request.
func (c *control) forCloudSlot(slot int) *control {
	base, ok := http.DefaultTransport.(*http.Transport)
	if !ok || c.http.Transport != nil {
		return c
	}
	tr := base.Clone()
	if slot == 1 && tr.DialContext != nil {
		tr.DialContext = backupDial(tr.DialContext)
	}
	return &control{base: c.base, secret: c.secret, http: client(tr)}
}

type dialTCP func(context.Context, string, string) (net.Conn, error)

// Only the initial TCP connection changes. Keep the hostname, TLS checks,
// proxy settings and any explicit network. On IPv6-only machines fall back
// to normal dialing within the original request budget.
func backupDial(dial dialTCP) dialTCP {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if network != "tcp" {
			return dial(ctx, network, addr)
		}
		probe, cancel := context.WithTimeout(ctx, time.Second)
		conn, err := dial(probe, "tcp4", addr)
		cancel()
		if err == nil || ctx.Err() != nil {
			return conn, err
		}
		return dial(ctx, network, addr)
	}
}

func runCloud(ctx context.Context, ctl *control, serverID string, wake Wakeups, ssh func(context.Context) (net.Conn, error)) error {
	status, stopStatus := watchCloudStatus(os.Getenv("NOTIFY_SOCKET"))
	defer stopStatus()
	var wg sync.WaitGroup
	var sessions sshSessions
	var legacy atomic.Int32
	// Active streams and the two standing offers share these slots: the App's workspace,
	// its file transfers and every device's reverse link each hold one.
	limit := make(chan struct{}, 64)
	epoch := time.Now()
	// The global offers remain available to old clients and during a regional
	// outage. An unlisted server never requests or dials the extra route.
	regionalReady := make(chan struct{}, 1)
	for slot, changed := range wake {
		regional := slot == regionalSlot
		wg.Go(func() {
			slotControl := ctl.forCloudSlot(slot)
			if slotControl != ctl {
				defer slotControl.http.CloseIdleConnections()
			}
			options := dialOptions{status: status, mode: sshListen}
			if slot == 0 || regional {
				options.serving = func() bool { return legacy.Load() > 0 || sessions.serving() }
			}
			var recovery offerRecovery
			delay := time.Second
			enabled := !regional
			for ctx.Err() == nil {
				if !enabled {
					select {
					case <-regionalReady:
						enabled = true
					case <-ctx.Done():
						return
					}
				}
				select {
				case limit <- struct{}{}:
				case <-ctx.Done():
					return
				}
				// A change queued while this slot was inactive is already
				// covered by the new ticket request.
				select {
				case <-changed:
					delay = time.Second
				default:
				}
				var t struct {
					ticket
					RegionalAvailable bool `json:"regionalAvailable"`
					RegionalOnly      bool `json:"regionalOnly"`
				}
				body := map[string]any{"serverId": serverID}
				if regional {
					body["regional"] = true
				}
				err := slotControl.post(ctx, cloudTicketPath, body, &t)
				if regional && (err == errDisabled || (err == nil && !t.RegionalOnly)) {
					<-limit
					enabled = false
					continue
				}
				if err == nil && !regional && t.RegionalAvailable {
					select {
					case regionalReady <- struct{}{}:
					default:
					}
				}
				if err == nil {
					var remote net.Conn
					started := time.Now()
					standby := standbyWindow(slot, started.Sub(epoch))
					var preface string
					remote, preface, err = waitForPair(ctx, slotControl, t.ticket, standby, options, changed)
					if time.Since(started) >= time.Minute {
						delay = time.Second
						if err == errRenew {
							<-limit
							continue
						}
					}
					if err == nil {
						delay = time.Second
						wg.Go(func() {
							defer func() { <-limit }()
							defer remote.Close()
							if preface != "" {
								sessions.serve(ctx, &wg, remote, preface, t.Revision, ssh)
								return
							}
							legacy.Add(1)
							defer legacy.Add(-1)
							local, err := ssh(ctx)
							if err != nil {
								return
							}
							defer local.Close()
							bridge(ctx, local, remote)
						})
						continue
					}
				}
				<-limit
				wait, next := recovery.retry(err, delay, options.serving)
				delay = next
				select {
				case <-ctx.Done():
					return
				case <-changed:
					delay = time.Second
				case <-time.After(wait):
				}
			}
		})
	}
	wg.Wait()
	return nil
}

var errPolicyChanged = errors.New("relay policy changed")

// A standing offer can wait minutes for revalidation, but only a peer on the
// same revision can pair with it. Replace it on ACK without interrupting SSH.
func waitForPair(ctx context.Context, ctl *control, t ticket, standby time.Duration, options dialOptions, changed <-chan os.Signal) (net.Conn, string, error) {
	attempt, cancel := context.WithCancel(ctx)
	defer cancel()
	var conn net.Conn
	var preface string
	var err error
	done := make(chan struct{})
	go func() {
		defer close(done)
		conn, preface, err = dialTracked(attempt, ctl.http, t, standby+10*time.Second, standby, options)
	}()
	select {
	case <-done:
	case <-changed:
		cancel()
		<-done
		if err != nil {
			return nil, "", errPolicyChanged
		}
	}
	return conn, preface, err
}

// Only the offer monitoring interactive SSH shortens a network outage.
// The old stream can expire in 15s while the phone is still trying to rejoin.
// Keep exponential backoff for idle slots and restore its full value after
// the bounded recovery window. Never accelerate a refusal or a busy service.
type offerRecovery struct{ until time.Time }

func (r *offerRecovery) retry(err error, delay time.Duration, serving func() bool) (time.Duration, time.Duration) {
	wait, next := cloudRetry(err, delay)
	if serving == nil {
		return wait, next
	}
	if delay == time.Second {
		r.until = time.Time{}
	}
	// A different slot may pair after this one started backing off.
	// Arm once per outage, even when activity arrives late.
	if r.until.IsZero() && serving() {
		r.until = time.Now().Add(90 * time.Second)
	}
	if delay <= 4*time.Second || !time.Now().Before(r.until) || errors.Is(err, ErrRateLimited) || errors.Is(err, ErrUpgradeRefused) || errors.Is(err, ErrServer) || errors.Is(err, context.Canceled) {
		return wait, next
	}
	// A failed ticket request may still expose the original socket error.
	// A WebSocket error is sanitized before reaching this loop.
	var op *net.OpError
	if err == errSilentOffer || errors.Is(err, errUnavailable) || IsDialFailure(err) || errors.Is(err, context.DeadlineExceeded) ||
		errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || (errors.As(err, &op) && (op.Op == "read" || op.Op == "write")) {
		wait = min(wait, 4*time.Second+rand.N(time.Second))
	}
	return wait, next
}

// A deployment without a relay needs only an infrequent capability check.
// A mode change, in contrast, can be acknowledged while the App is dialing.
func cloudRetry(err error, delay time.Duration) (wait, next time.Duration) {
	// A missed pong has already spent the response budget. Refill once
	// without another second of backoff. Repeated losses still back off.
	if err == errSilentOffer && delay == time.Second {
		return 50*time.Millisecond + rand.N(100*time.Millisecond), 2 * time.Second
	}
	if errors.Is(err, ErrRateLimited) {
		delay = max(delay, 30*time.Second)
	}
	switch err {
	case errPolicyChanged:
		return 0, time.Second
	case errDisabled:
		return 5*time.Minute + rand.N(time.Minute), time.Second
	case errDenied, errInvalid:
		return time.Minute + rand.N(15*time.Second), time.Second
	case errPolicyPending:
		delay = min(delay, 8*time.Second)
		return delay + rand.N(delay/4), min(2*delay, 8*time.Second)
	default:
		return delay + rand.N(delay/4), min(2*delay, time.Minute)
	}
}

func bridge(ctx context.Context, local, remote net.Conn) {
	done := make(chan struct{}, 2)
	copyTo := func(dst, src net.Conn) { _, _ = io.Copy(dst, src); done <- struct{}{} }
	go copyTo(remote, local)
	go copyTo(local, remote)
	select {
	case <-ctx.Done():
	case <-done:
	}
	// Unblock both copies, including a stalled SSH banner on localhost.
	local.Close()
	remote.Close()
}
