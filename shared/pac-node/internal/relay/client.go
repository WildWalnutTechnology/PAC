package relay

import (
	"context"
	"net"
	"net/http"
	"sync"
	"time"
)

// Client is the relay as the account network uses it (internal/tunnel/pacnet.go): the
// caller obtains each ticket from the control plane itself.
type Client struct {
	// HTTP dials the relay; nil uses the default transport. Redirects are never followed.
	HTTP *http.Client
}

func (c Client) http() *http.Client {
	if c.HTTP == nil {
		return client(nil)
	}
	return client(c.HTTP.Transport)
}

// Dial redeems a ticket (the JSON the control plane returned) and waits for the peer.
func (c Client) Dial(ctx context.Context, data []byte) (net.Conn, error) {
	return dialDevice(ctx, c.http(), data, true)
}

// DialSSH selects a standard SSH ticket (and, when authorized, a regional
// alternative) using this client's transport. It cannot mint a network ticket.
func (c Client) DialSSH(ctx context.Context, data []byte, recent *RegionalCooldown) (net.Conn, *RegionalCooldown, error) {
	return dialPreferred(ctx, c.http(), data, false, recent)
}

// Stand keeps two standing offers on the caller's hub until ctx ends. issue fetches a fresh
// ticket; handle owns each paired stream and is given what the relay said about the caller.
// Active streams and the standing offers share 64 slots.
func (c Client) Stand(ctx context.Context, issue func(context.Context) ([]byte, error), handle func(conn net.Conn, preface string), servingSSH func() bool) {
	var wg sync.WaitGroup
	limit := make(chan struct{}, 64)
	epoch := time.Now()
	for slot := range 2 {
		wg.Go(func() {
			var options dialOptions
			if slot == 0 {
				options.serving = servingSSH
			}
			var recovery offerRecovery
			delay := time.Second
			for ctx.Err() == nil {
				select {
				case limit <- struct{}{}:
				case <-ctx.Done():
					return
				}
				started := time.Now()
				conn, preface, err := c.offer(ctx, issue, standbyWindow(slot, started.Sub(epoch)), options)
				if err == nil {
					delay = time.Second
					wg.Go(func() {
						defer func() { <-limit }()
						handle(conn, preface)
					})
					continue
				}
				<-limit
				if err == errRenew && time.Since(started) >= time.Minute {
					delay = time.Second
					continue
				}
				wait, next := recovery.retry(err, delay, options.serving)
				delay = next
				select {
				case <-ctx.Done():
					return
				case <-time.After(wait):
				}
			}
		})
	}
	wg.Wait()
}

func (c Client) offer(ctx context.Context, issue func(context.Context) ([]byte, error), standby time.Duration, options dialOptions) (net.Conn, string, error) {
	data, err := issue(ctx)
	if err != nil {
		return nil, "", err
	}
	t, err := networkTicket(data)
	if err != nil {
		return nil, "", err
	}
	return dialTracked(ctx, c.http(), t, standby+10*time.Second, standby, options)
}

// The account network's tickets carry no policy revision.
func networkTicket(data []byte) (ticket, error) {
	t, err := parseTicket(data)
	if err == nil && t.Revision == 0 {
		t.Revision = 1
	}
	return t, err
}
