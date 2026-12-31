package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"time"

	"github.com/coder/websocket"
)

var errWatchUnavailable = errors.New("连接策略通知不可用")

// ACO still fetches and acknowledges policy over HTTPS. This socket only wakes the
// watcher. Keep the registration token out of arguments, URLs and error messages.
func cmdConnectionWatch(ctx context.Context, args []string) error {
	if len(args) != 1 {
		return errWatchUnavailable
	}
	token, err := io.ReadAll(io.LimitReader(os.Stdin, 65))
	if err != nil {
		return errWatchUnavailable
	}
	return watchConnection(ctx, os.Getenv("PAC_CONTROL_PLANE_URL"), os.Getenv("PAC_SERVER_ID"), args[0], string(token), nil)
}

func watchConnection(ctx context.Context, base, id, revision, token string, transport http.RoundTripper) error {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return errWatchUnavailable
	}
	n, err := strconv.ParseUint(revision, 10, 53)
	if err != nil || n == 0 || strconv.FormatUint(n, 10) != revision ||
		!regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`).MatchString(id) || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(token) {
		return errWatchUnavailable
	}
	u.Scheme = "wss"
	dialCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	conn, _, err := websocket.Dial(dialCtx, u.JoinPath("api/runtime/connection/events").String(), &websocket.DialOptions{
		HTTPClient: &http.Client{
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		HTTPHeader: http.Header{
			"Authorization":             {"Bearer " + token},
			"X-Pac-Server-Id":           {id},
			"X-Pac-Connection-Revision": {revision},
		},
	})
	cancel()
	if err != nil {
		return errWatchUnavailable
	}
	defer conn.CloseNow()
	conn.SetReadLimit(32)
	changed := make(chan bool, 1)
	go func() {
		kind, data, err := conn.Read(ctx)
		changed <- err == nil && kind == websocket.MessageText && string(data) == "changed"
	}()
	// Ping control frames are answered by the edge even while the object sleeps.
	// Bound a blackholed connection to less than the old 25s watch interval.
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case ok := <-changed:
			if ok {
				return nil
			}
			return errWatchUnavailable
		case <-ctx.Done():
			return ctx.Err()
		case <-ping.C:
			pingCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			err := conn.Ping(pingCtx)
			cancel()
			if err != nil {
				return errWatchUnavailable
			}
		}
	}
}
