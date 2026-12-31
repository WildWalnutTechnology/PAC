package relay

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/time/rate"
)

type lease struct {
	ServerID  string `json:"serverId"`
	Role      string `json:"role"`
	Revision  int64  `json:"connectionRevision"`
	ExpiresAt int64  `json:"expiresAt"`
	SessionID string `json:"sessionId"`
}

type matchKey struct {
	server   string
	revision int64
}

type pool struct {
	devices chan *peer
	count   int
}

type gateway struct {
	ctl        *control
	checkEvery time.Duration
	limiter    *rate.Limiter
	capacity   chan struct{}
	mu         sync.Mutex
	pools      map[matchKey]*pool
}

func newGateway(ctl *control) *gateway {
	return &gateway{ctl: ctl, checkEvery: 45 * time.Second, limiter: rate.NewLimiter(200, 400), capacity: make(chan struct{}, 4096), pools: make(map[matchKey]*pool)}
}

// Serve terminates TLS itself. WebSocket streams are tied to ctx even after
// net/http hands their ownership to the handler.
func Serve(ctx context.Context, base, secret, addr, cert, key string) error {
	ctl, err := newControl(base, secret)
	if err != nil {
		return err
	}
	if cert == "" || key == "" {
		return errors.New("relay-gateway needs a TLS certificate and key")
	}
	s := &http.Server{Addr: addr, Handler: newGateway(ctl), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second,
		MaxHeaderBytes: 8192, TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12},
		BaseContext: func(net.Listener) context.Context { return ctx }}
	stop := context.AfterFunc(ctx, func() { s.Close() })
	defer stop()
	err = s.ListenAndServeTLS(cert, key)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (g *gateway) reserve(k matchKey) (*pool, func()) {
	g.mu.Lock()
	defer g.mu.Unlock()
	q := g.pools[k]
	if q == nil {
		q = &pool{devices: make(chan *peer)}
		g.pools[k] = q
	}
	// Two endpoints per active connection, plus headroom for the waiting pool.
	if q.count >= 40 {
		return nil, nil
	}
	q.count++
	return q, func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		q.count--
		if q.count == 0 {
			delete(g.pools, k)
		}
	}
}

// Only a validated cloud offer can request longer standby. Lease checks and
// revocation continue throughout. Keep three minutes for legacy senders.
func requestedStandby(header string) time.Duration {
	seconds, err := strconv.Atoi(header)
	if err != nil || seconds < 60 || seconds > int(cloudStandby/time.Second) {
		return 3 * time.Minute
	}
	return time.Duration(seconds) * time.Second
}

func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if r.Method != "GET" || r.URL.Path != "/relay" || r.URL.RawQuery != "" || r.Header.Get("Origin") != "" ||
		!strings.EqualFold(r.Header.Get("Upgrade"), "websocket") || !ok || token == "" || len(token) > 2048 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if !g.limiter.Allow() {
		http.Error(w, "busy", http.StatusTooManyRequests)
		return
	}
	select {
	case g.capacity <- struct{}{}:
		defer func() { <-g.capacity }()
	default:
		http.Error(w, "busy", http.StatusServiceUnavailable)
		return
	}
	mode := r.Header.Get(sshStreamHeader)
	body := map[string]string{"ticket": token}
	if mode == "open" || mode == "resume" {
		body["sshStream"] = "v1"
	}
	var l struct {
		lease
		SSHPeer string `json:"sshPeer"`
	}
	err := g.ctl.post(r.Context(), "/api/relay/consume", body, &l)
	if errors.Is(err, ErrRateLimited) {
		http.Error(w, "busy", http.StatusTooManyRequests)
		return
	}
	if errors.Is(err, errUnavailable) {
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
		return
	}
	if err != nil || (l.Role != "device" && l.Role != "cloud") || l.ServerID == "" || l.Revision <= 0 || l.SessionID == "" || l.ExpiresAt <= time.Now().UnixMilli() {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	q, release := g.reserve(matchKey{l.ServerID, l.Revision})
	if q == nil {
		http.Error(w, "busy", http.StatusTooManyRequests)
		return
	}
	defer release()
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer c.CloseNow()
	ctx, cancel := context.WithDeadline(r.Context(), time.UnixMilli(l.ExpiresAt))
	defer cancel()
	p := &peer{ctx: ctx, stop: cancel, ws: c, frames: make(chan []byte), sessionID: l.SessionID}
	go p.read()
	go p.monitor(g.ctl, l.SessionID, g.checkEvery)
	if l.Role == "device" {
		if body["sshStream"] != "" && validSSHPeer(l.SSHPeer) {
			p.mode, p.sshPeer = mode, l.SSHPeer
		}
		select {
		case q.devices <- p:
			<-ctx.Done()
		case <-ctx.Done():
		case <-time.After(devicePairWait):
		}
		return
	}
	select {
	case d := <-q.devices:
		defer d.stop()
		// Either socket can predate a policy change. Refuse
		// new pairs on an outage even during the grace period for live SSH.
		var status struct {
			Valid map[string]bool `json:"valid"`
		}
		sessions := []string{l.SessionID, d.sessionID}
		if g.ctl.post(ctx, "/api/relay/validate", map[string][]string{"sessionIds": sessions}, &status) != nil ||
			!status.Valid[l.SessionID] || !status.Valid[d.sessionID] || d.ctx.Err() != nil {
			return
		}
		cloud, device := "paired", "paired"
		if mode == sshListen && d.sshPeer != "" {
			device += " " + d.mode
			cloud = device + " " + d.sshPeer
		}
		if !p.announce(cloud) || !d.announce(device) {
			return
		}
		go forward(p, d)
		forward(d, p)
	case <-ctx.Done():
	case <-time.After(requestedStandby(r.Header.Get("X-Pac-Relay-Standby"))):
		_ = c.Close(websocket.StatusGoingAway, "renew")
	}
}

type peer struct {
	mode, sshPeer string
	sessionID     string
	ctx           context.Context
	stop          context.CancelFunc
	ws            *websocket.Conn
	frames        chan []byte
}

// Only binary SSH bytes cross the pairing boundary. No HTTP headers, addresses,
// usernames, ticket material or WebSocket close reasons are copied to the peer.
func (p *peer) read() {
	defer p.stop()
	p.ws.SetReadLimit(128 << 10)
	for {
		kind, b, err := p.ws.Read(p.ctx)
		if err != nil || kind != websocket.MessageBinary || len(b) == 0 {
			return
		}
		select {
		case p.frames <- b:
		case <-p.ctx.Done():
			return
		}
	}
}

func (p *peer) announce(message string) bool {
	ctx, cancel := context.WithTimeout(p.ctx, 5*time.Second)
	defer cancel()
	return p.ws.Write(ctx, websocket.MessageText, []byte(message)) == nil
}

func forward(src, dst *peer) {
	defer src.stop()
	defer dst.stop()
	for {
		select {
		case <-src.ctx.Done():
			return
		case <-dst.ctx.Done():
			return
		case data := <-src.frames:
			if dst.ws.Write(dst.ctx, websocket.MessageBinary, data) != nil {
				return
			}
		}
	}
}

func (p *peer) monitor(ctl *control, sessionID string, interval time.Duration) {
	defer p.stop()
	ping := time.NewTicker(20 * time.Second)
	defer ping.Stop()
	check := time.NewTicker(interval)
	defer check.Stop()
	grace := time.NewTimer(2 * time.Minute)
	defer grace.Stop()
	for {
		select {
		case <-p.ctx.Done():
			return
		case <-grace.C:
			return
		case <-ping.C:
			ctx, cancel := context.WithTimeout(p.ctx, 10*time.Second)
			err := p.ws.Ping(ctx)
			cancel()
			if err != nil {
				return
			}
		case <-check.C:
			var status struct {
				Valid bool `json:"valid"`
			}
			err := ctl.post(p.ctx, "/api/relay/validate", map[string]string{"sessionId": sessionID}, &status)
			if err == nil && status.Valid {
				grace.Reset(2 * time.Minute)
				continue
			}
			if !errors.Is(err, errUnavailable) && !errors.Is(err, ErrRateLimited) {
				return
			}
		}
	}
}
