package screenrtc

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"

	remote "github.com/wuzihuang/pac/pac-node/internal/remotescreen"
)

// A locally started issuer grants a single randomly named room to the next
// verified test session. The host cannot be redirected by the controller.
func localPair(ctx context.Context, socket string) ([2]Ticket, error) {
	var pair [2]Ticket
	bad := errors.New("invalid RTC ticket source")
	if !filepath.IsAbs(socket) {
		return pair, bad
	}
	for _, path := range []string{filepath.Dir(socket), socket} {
		st, err := os.Lstat(path)
		if err != nil || st.Mode().Perm()&0077 != 0 || st.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
			return pair, bad
		}
		if path == socket && st.Mode()&os.ModeSocket == 0 || path != socket && !st.IsDir() {
			return pair, bad
		}
	}
	c, err := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "unix", socket)
	if err != nil {
		return pair, bad
	}
	defer c.Close()
	if c.SetDeadline(time.Now().Add(2*time.Second)) != nil {
		return pair, bad
	}
	if json.NewDecoder(io.LimitReader(c, 32<<10)).Decode(&pair) != nil || !validPair(pair[0], pair[1]) {
		return [2]Ticket{}, bad
	}
	return pair, nil
}

// LocalPublisher never sends the signing secret or publisher token to the
// viewer. Only Run2 can release the subscriber grant after local consent.
func LocalPublisher(ctx context.Context, helper, socket string) (*remote.H264Transport, func() error, error) {
	pair, err := localPair(ctx, socket)
	if err != nil {
		return nil, nil, err
	}
	transport, ep, err := publish(ctx, helper, pair)
	if err != nil {
		return nil, nil, err
	}
	return transport, ep.Close, nil
}
