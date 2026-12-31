// Package relay connects two independently authenticated, outbound WebSockets.
// Only the control plane can assign the host, role, policy revision and lease.
package relay

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/coder/websocket"
)

type ticket struct {
	URL       string `json:"url"`
	Value     string `json:"ticket"`
	ExpiresAt int64  `json:"expiresAt"`
	Revision  int64  `json:"connectionRevision"`
}

var (
	errPolicyPending = errors.New("relay awaiting policy confirmation")
	errDisabled      = errors.New("relay disabled")
	errRenew         = errors.New("unused relay offer expired")
	errSilentOffer   = errors.New("standby relay missed an active ping")
	errDenied        = errors.New("relay authorization denied")
	errUnavailable   = errors.New("relay service unavailable")
	errDial          = fmt.Errorf("%w: unreachable", errUnavailable)
	errInvalid       = errors.New("invalid relay credentials")
	ErrRateLimited   = errors.New("relay rate limited")
	// ErrPairingWait marks a device that already spent the pairing window
	// waiting. A normal close by itself says nothing about the peer or policy.
	ErrPairingWait = errors.New("pairing wait elapsed")
	// ErrTicketTimeout identifies a full wait for a device ticket. Never
	// shorten backoff for a policy decision, certificate error or HTTP reply.
	ErrTicketTimeout = fmt.Errorf("%w: ticket timeout", errUnavailable)
	// ErrUpgradeRefused stops a live SSH handoff on an explicit authorization failure.
	ErrUpgradeRefused = fmt.Errorf("%w: authorization refused", errUnavailable)
	// ErrServer identifies an HTTP 5xx during ticket issuance or upgrade.
	// An authorization refusal or an ambiguous socket close must never match it.
	ErrServer = fmt.Errorf("%w: server error", errUnavailable)
)

// IsDialFailure recognizes only failures before a socket was established.
// Account-network ticket requests return transport errors directly, while a
// WSS upgrade must strip the URL and all upstream details from its error.
func IsDialFailure(err error) bool {
	if errors.Is(err, errDial) {
		return true
	}
	var cert *tls.CertificateVerificationError
	if errors.Is(err, context.Canceled) || errors.As(err, &cert) {
		return false
	}
	var dns *net.DNSError
	if errors.As(err, &dns) {
		return true
	}
	var op *net.OpError
	if !errors.As(err, &op) || op.Op != "dial" || errors.Is(op.Err, os.ErrPermission) {
		return false
	}
	// ConnectEx uses Winsock error numbers, unlike POSIX connect. Both
	// report a syscall error before the HTTP upgrade or TLS handshake.
	var errno syscall.Errno
	return op.Timeout() || errors.As(op.Err, &errno)
}

// The route log is shown to the user. Keep the stage and safe error category,
// never an upstream message, ticket, URL or WebSocket close reason.
func unavailable(stage string, res *http.Response, cause error) error {
	var cert *tls.CertificateVerificationError
	var dns *net.DNSError
	var network net.Error
	detail := "transport failed"
	switch {
	case res != nil && limitedResponse(res):
		return fmt.Errorf("%w: %s HTTP %d", ErrRateLimited, stage, res.StatusCode)
	case res != nil && (res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden):
		return fmt.Errorf("%w: %s HTTP %d", ErrUpgradeRefused, stage, res.StatusCode)
	case res != nil && res.StatusCode >= 500 && res.StatusCode < 600:
		return fmt.Errorf("%w: %s HTTP %d", ErrServer, stage, res.StatusCode)
	case res != nil:
		detail = fmt.Sprintf("HTTP %d", res.StatusCode)
	case errors.As(cause, &cert):
		detail = "TLS certificate rejected"
	case errors.As(cause, &dns):
		detail = "DNS lookup failed"
	case errors.Is(cause, context.Canceled):
		detail = "cancelled"
	case errors.As(cause, &network) && network.Timeout():
		if stage == "ticket" {
			return ErrTicketTimeout
		}
		detail = "timeout"
	case websocket.CloseStatus(cause) != -1:
		detail = fmt.Sprintf("closed (%d)", websocket.CloseStatus(cause))
	case cause == nil:
		detail = "unexpected response"
	}
	kind := errUnavailable
	if res == nil && stage == "upgrade" && IsDialFailure(cause) {
		kind = errDial
	}
	return fmt.Errorf("%w: %s %s", kind, stage, detail)
}

const maxJSON = 16 << 10
const cloudTicketPath = "/api/runtime/relay-ticket"

// Never carry the gateway or machine credential across a control-plane redirect.
func client(transport http.RoundTripper) *http.Client {
	return &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

type control struct {
	base, secret string
	http         *http.Client
}

func newControl(base, secret string) (*control, error) {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || secret == "" {
		return nil, errInvalid
	}
	return &control{strings.TrimRight(base, "/"), secret, client(nil)}, nil
}

func (c *control) post(ctx context.Context, path string, body any, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	payload, err := json.Marshal(body)
	if err != nil {
		return errInvalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+path, bytes.NewReader(payload))
	if err != nil {
		return errInvalid
	}
	req.Header.Set("Authorization", "Bearer "+c.secret)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		if path == cloudTicketPath && ctx.Err() != context.Canceled {
			c.http.CloseIdleConnections()
		}
		return errUnavailable
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		if limitedResponse(res) {
			return ErrRateLimited
		}
		if path == cloudTicketPath {
			switch res.StatusCode {
			case http.StatusConflict:
				return errPolicyPending
			case http.StatusNotFound:
				return errDisabled
			}
			if res.StatusCode >= 500 && res.StatusCode < 600 {
				return ErrServer
			}
		}
		if res.StatusCode >= 400 && res.StatusCode < 500 && res.StatusCode != 429 && res.StatusCode != 408 {
			return errDenied
		}
		return errUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxJSON+1))
	// A transport cut while reading a ticket says nothing about the
	// credential. Keep malformed, complete replies on the slow path.
	if err != nil && path == cloudTicketPath && len(data) <= maxJSON {
		if ctx.Err() != context.Canceled {
			c.http.CloseIdleConnections()
		}
		return errUnavailable
	}
	if err != nil || len(data) > maxJSON || json.Unmarshal(data, out) != nil {
		return errInvalid
	}
	return nil
}

func limitedResponse(res *http.Response) bool {
	return res.StatusCode == http.StatusTooManyRequests || (res.StatusCode >= 500 && res.Header.Get("Retry-After") != "")
}

// DialFile reads the App's private per-spawn file. Its owner removes the file.
func DialFile(ctx context.Context, filename string) (net.Conn, error) {
	f, err := os.Open(filename)
	if err != nil {
		return nil, errInvalid
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return nil, errInvalid
	}
	data, err := io.ReadAll(io.LimitReader(f, maxJSON+1))
	if err != nil {
		return nil, errInvalid
	}
	return DialTicket(ctx, data)
}

// DialTicket waits for an authorized cloud peer. The caller owns the returned
// stream after dialing, so cancelling the sibling route probes will not kill it.
func DialTicket(ctx context.Context, data []byte) (net.Conn, error) {
	return dialDevice(ctx, client(nil), data, false)
}

// RegionalCooldown only reorders the two endpoints in a fresh ticket.
// The deadline is fixed so frequent reconnects cannot postpone recovery.
type RegionalCooldown struct {
	Revision int64 `json:"revision"`
	Until    int64 `json:"until"`
	MainMs   int64 `json:"mainMs"`
}

const regionalRetry = 30 * time.Second

func (c *RegionalCooldown) Active(now time.Time) bool {
	return c != nil && c.Revision > 0 && c.Until > now.UnixMilli() && c.Until <= now.Add(regionalRetry).UnixMilli()
}

// If the formerly healthy main route also stalls, give the recovering
// regional relay a chance after twice the last successful SSH setup time.
func (c *RegionalCooldown) headStart() time.Duration {
	return 2 * time.Duration(max(100, min(375, c.MainMs))) * time.Millisecond
}

// DialTicketWithCooldown returns a hint only when the main relay won a
// dual-route SSH dial. The caller persists it only for the selected stream.
func DialTicketWithCooldown(ctx context.Context, data []byte, recent *RegionalCooldown) (net.Conn, *RegionalCooldown, error) {
	return dialPreferred(ctx, client(nil), data, false, recent)
}

// ReadSSHBanner waits for the SSH server after transport pairing. Replay the
// identification string through to the outer SSH process for host verification.
func ReadSSHBanner(src io.Reader) (io.Reader, error) {
	r := bufio.NewReaderSize(src, 4096)
	var prefix bytes.Buffer
	for prefix.Len() < 4096 {
		line, err := r.ReadSlice('\n')
		if err != nil {
			return nil, err
		}
		prefix.Write(line)
		if prefix.Len() > 4096 {
			break
		}
		if bytes.HasPrefix(line, []byte("SSH-2.0-")) || bytes.HasPrefix(line, []byte("SSH-1.99-")) {
			return io.MultiReader(&prefix, r), nil
		}
	}
	return nil, errors.New("invalid SSH identification")
}

type sshStream struct {
	net.Conn
	reader io.Reader
}

func (s *sshStream) Read(dst []byte) (int, error) { return s.reader.Read(dst) }

func (s *sshStream) ReadFrom(src io.Reader) (int64, error) { return copyToRelay(s, src) }

// Wait for SSH on each competing route. A gateway can return "paired" while
// the peer is stuck reaching sshd. The other route must remain available.
func readySSH(ctx context.Context, c net.Conn, wait time.Duration) (net.Conn, error) {
	_ = c.SetReadDeadline(time.Now().Add(wait))
	stop := context.AfterFunc(ctx, func() { c.Close() })
	reader, err := ReadSSHBanner(c)
	if !stop() || err != nil || ctx.Err() != nil {
		c.Close()
		return nil, unavailable("SSH identification", nil, err)
	}
	_ = c.SetReadDeadline(time.Time{})
	return &sshStream{c, reader}, nil
}

// An optional independent regional gateway has its own one-use SSH ticket.
// Normally start there, then try the main relay; only the winner carries SSH.
func dialDevice(ctx context.Context, h *http.Client, data []byte, network bool) (net.Conn, error) {
	conn, _, err := dialPreferred(ctx, h, data, network, nil)
	return conn, err
}

func dialPreferred(ctx context.Context, h *http.Client, data []byte, network bool, recent *RegionalCooldown) (net.Conn, *RegionalCooldown, error) {
	return pickRelay(ctx, data, relayPreference{network: network, recent: recent}, func(ctx context.Context, t ticket, competing bool) (net.Conn, error) {
		c, err := dial(ctx, h, t, pairingWait, 0)
		if err == nil && competing {
			return readySSH(ctx, c, pairingWait)
		}
		return c, err
	})
}

const pairingWait = 12 * time.Second

type relayAttempt func(context.Context, ticket, bool) (net.Conn, error)

type relayPreference struct {
	network      bool
	recent       *RegionalCooldown
	maxHeadStart time.Duration
	standby      bool
}

func pickRelay(ctx context.Context, data []byte, preference relayPreference, connect relayAttempt) (net.Conn, *RegionalCooldown, error) {
	var t struct {
		ticket
		Regional *ticket `json:"regional"`
	}
	if len(data) > maxJSON || json.Unmarshal(data, &t) != nil {
		return nil, nil, errInvalid
	}
	if preference.network && t.Revision == 0 && t.Regional == nil {
		t.Revision = 1
	}
	if t.Regional == nil {
		conn, err := connect(ctx, t.ticket, false)
		return conn, nil, err
	}
	if t.Revision <= 0 || t.Regional.Revision != t.Revision || t.Regional.Value == t.Value || t.Regional.URL == t.URL {
		return nil, nil, errInvalid
	}
	recent := preference.recent
	cooling := recent.Active(time.Now()) && recent.Revision == t.Revision
	// When the regional endpoint won, try to park the other authorized
	// route. A known regional failure still observes its fixed cooldown.
	mainFirst := cooling || (preference.standby && recent == nil)
	headStart := 750 * time.Millisecond
	if cooling {
		headStart = recent.headStart()
	}
	if preference.maxHeadStart > 0 {
		headStart = min(headStart, preference.maxHeadStart)
	}
	attempt, stop := context.WithCancel(ctx)
	defer stop()
	type result struct {
		conn net.Conn
		main bool
		err  error
	}
	results := make(chan result)
	var mainStarted time.Time
	start := func(main bool) {
		route := t.Regional
		if main {
			route = &t.ticket
			mainStarted = time.Now()
		}
		go func() {
			conn, err := connect(attempt, *route, true)
			select {
			case results <- result{conn, main, err}:
			case <-attempt.Done():
				if conn != nil {
					conn.Close()
				}
			}
		}()
	}
	start(mainFirst)
	var limited error
	fallback := time.NewTimer(headStart)
	defer fallback.Stop()
	var delay <-chan time.Time = fallback.C
	for remaining := 2; ; {
		select {
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		case <-delay:
			delay = nil
			start(!mainFirst)
		case got := <-results:
			remaining--
			if got.err == nil {
				if !got.main {
					return got.conn, nil, nil
				}
				now := time.Now()
				until := now.Add(regionalRetry).UnixMilli()
				if cooling {
					until = recent.Until
				}
				return got.conn, &RegionalCooldown{Revision: t.Revision, Until: until, MainMs: now.Sub(mainStarted).Milliseconds()}, nil
			}
			if stopResume(got.err) {
				return nil, nil, got.err
			}
			if errors.Is(got.err, ErrRateLimited) {
				limited = got.err
			}
			if remaining == 0 {
				// A late pairing timeout must not mask either route's 429.
				if limited != nil {
					return nil, nil, limited
				}
				return nil, nil, got.err
			}
			if delay != nil {
				delay = nil
				start(!mainFirst)
			}
		}
	}
}

func parseTicket(data []byte) (ticket, error) {
	var t ticket
	if len(data) > maxJSON || json.Unmarshal(data, &t) != nil {
		return t, errInvalid
	}
	return t, nil
}

// standby is how long an unused cloud offer asks the relay to keep it (zero for a device).
// While it waits, and after it is paired, the socket sends protocol pings: an idle
// WebSocket is otherwise cut by the edge in front of the relay.
func dial(ctx context.Context, h *http.Client, t ticket, wait, standby time.Duration) (net.Conn, error) {
	conn, _, err := dialPreface(ctx, h, t, wait, standby)
	return conn, err
}

// Network leases pass the port and the authenticated caller to the listener.
func dialPreface(ctx context.Context, h *http.Client, t ticket, wait, standby time.Duration) (net.Conn, string, error) {
	return dialTracked(ctx, h, t, wait, standby, dialOptions{})
}

type dialOptions struct {
	status  cloudStatus
	mode    string
	serving func() bool
}

func dialTracked(ctx context.Context, h *http.Client, t ticket, wait, standby time.Duration, options dialOptions) (net.Conn, string, error) {
	u, err := url.Parse(t.URL)
	if err != nil || u.Scheme != "wss" || u.Hostname() == "" || u.User != nil || u.Path != "/relay" || u.RawQuery != "" || u.Fragment != "" || t.Revision <= 0 || t.ExpiresAt <= time.Now().UnixMilli() || t.Value == "" || len(t.Value) > 2048 {
		return nil, "", errInvalid
	}
	handshake, cancel := context.WithTimeout(ctx, 10*time.Second)
	header := http.Header{"Authorization": {"Bearer " + t.Value}}
	if options.mode != "" {
		header.Set(sshStreamHeader, options.mode)
	}
	if standby > 0 {
		header.Set("X-Pac-Relay-Standby", strconv.Itoa(int(standby/time.Second)))
		header.Set("X-Pac-Relay-Ready", "v1")
	}
	c, res, err := websocket.Dial(handshake, t.URL, &websocket.DialOptions{HTTPClient: h, HTTPHeader: header})
	cancel()
	if err != nil {
		return nil, "", unavailable("upgrade", res, err)
	}
	started := time.Now()
	match, cancel := context.WithTimeout(ctx, wait)
	live, stop := context.WithCancel(context.Background())
	// An upgraded SSH offer counts immediately, through pairing until its
	// WebSocket closes. Neither the ticket POST nor a device dial counts.
	stop = options.status.track(stop)
	var silent atomic.Bool
	go func(every, wait time.Duration) {
		defer stop()
		keepAlive(live, c, match.Done(), options.serving, every, wait, &silent)
	}(pingEvery, pingWait)
	c.SetReadLimit(1024)
	kind, msg, err := c.Read(match)
	// An SSH resume can race a whole set of stale NAT mappings. Confirm
	// reachability without spending the device's one-use ticket on a dead
	// offer. The original timeout, lease checks and pairing still apply.
	for standby > 0 && err == nil && kind == websocket.MessageText && string(msg) == "ready?" {
		if err = c.Write(match, websocket.MessageText, []byte("ready")); err != nil {
			break
		}
		kind, msg, err = c.Read(match)
	}
	elapsed := time.Since(started)
	cancel()
	preface, extra := strings.CutPrefix(string(msg), "paired")
	if extra && preface != "" {
		preface, extra = strings.CutPrefix(preface, " ")
	}
	if err != nil || kind != websocket.MessageText || !extra {
		stop()
		c.CloseNow()
		if websocket.CloseStatus(err) == websocket.StatusGoingAway {
			return nil, "", errRenew
		}
		if silent.Load() && ctx.Err() == nil && websocket.CloseStatus(err) == -1 {
			return nil, "", errSilentOffer
		}
		return nil, "", pairingFailure(err, elapsed, standby)
	}
	return &stream{Conn: websocket.NetConn(context.Background(), c, websocket.MessageBinary), stop: stop}, preface, nil
}

// Both relays allow ten seconds for a device to find a matching cloud offer.
// The relay's clock starts before our upgrade response arrives. Allow a second
// for transit, but never shorten backoff for a fast close or policy rejection.
const devicePairWait = 10 * time.Second

func pairingFailure(cause error, elapsed, standby time.Duration) error {
	err := unavailable("pairing", nil, cause)
	if standby == 0 && elapsed >= devicePairWait-time.Second &&
		(websocket.CloseStatus(cause) == websocket.StatusNormalClosure ||
			errors.Is(cause, context.DeadlineExceeded) || errors.Is(cause, io.EOF) || errors.Is(cause, io.ErrUnexpectedEOF)) {
		return fmt.Errorf("%w: %w", err, ErrPairingWait)
	}
	return err
}

var pingEvery, pingWait = 30 * time.Second, 20 * time.Second

type pingSocket interface {
	Ping(context.Context) error
	CloseNow() error
}

// While waiting for "paired" a reader is always active. A missing pong means that
// standby socket must be replaced. Once paired the owner can pause reading, and
// the pong will not be seen until it resumes. Do not tear down a healthy stream.
const (
	activeOfferEvery = 750 * time.Millisecond
	activeOfferWait  = time.Second
	// SSH may become interactive on a different socket during a slow
	// idle ping. Keep the 30s cadence but leave enough time to replace
	// this spare within the 10s pairing window.
	idleOfferWait = 3 * time.Second
)

func keepAlive(ctx context.Context, c pingSocket, paired <-chan struct{}, serving func() bool, every, timeout time.Duration, silent *atomic.Bool) {
	// The same network change can silently strand the live stream AND its
	// replacements. Watch one spare while a session is active, leaving time
	// to reissue a ticket and resume within the stream's 15-second grace.
	next := time.Now().Add(every)
	interval := every
	if serving != nil {
		interval = min(interval, activeOfferEvery)
	}
	tick := time.NewTimer(interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-paired:
			paired = nil
			interval = every
			next = time.Now().Add(every)
			tick.Reset(interval)
		case now := <-tick.C:
			wait := timeout
			active := false
			if paired != nil && serving != nil {
				if serving() {
					active = true
					wait = min(wait, activeOfferWait)
				} else if now.Before(next) {
					tick.Reset(min(interval, time.Until(next)))
					continue
				} else {
					wait = min(wait, idleOfferWait)
				}
			}
			next = now.Add(every)
			attempt, cancel := context.WithTimeout(ctx, wait)
			err := c.Ping(attempt)
			cancel()
			if errors.Is(err, context.DeadlineExceeded) {
				select {
				case <-paired:
					paired = nil
					interval = every
				default:
				}
				if paired == nil {
					err = nil
				} else if active || (serving != nil && serving()) {
					silent.Store(true)
				}
			}
			if err != nil && ctx.Err() == nil {
				c.CloseNow()
				return
			}
		}
		tick.Reset(min(interval, time.Until(next)))
	}
}

type stream struct {
	net.Conn
	stop context.CancelFunc
}

// maxFrame keeps every WebSocket message well under the relay's per-frame limit,
// whatever size the caller writes at once.
const maxFrame = 64 << 10

// Read up to one relay message instead of splitting an available SSH burst at
// io.Copy's 32 KiB boundary. Never wait for more bytes after a short read.
func (s *stream) ReadFrom(src io.Reader) (int64, error) { return copyToRelay(s, src) }

func copyToRelay(dst io.Writer, src io.Reader) (int64, error) {
	// Hide ReadFrom and WriteTo so CopyBuffer uses this buffer without recursing.
	return io.CopyBuffer(struct{ io.Writer }{dst}, struct{ io.Reader }{src}, make([]byte, maxFrame))
}

func (s *stream) Write(p []byte) (int, error) {
	written := 0
	for len(p) > 0 {
		n, err := s.Conn.Write(p[:min(len(p), maxFrame)])
		written += n
		if err != nil {
			return written, err
		}
		p = p[n:]
	}
	return written, nil
}

func (s *stream) Close() error {
	s.stop()
	return s.Conn.Close()
}
