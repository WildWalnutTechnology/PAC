package relay

import (
	"context"
	"fmt"
	"net"
	"os"
	"sync"
	"time"
)

type cloudStatus chan int

func (s cloudStatus) track(cancel context.CancelFunc) context.CancelFunc {
	if s == nil {
		return cancel
	}
	s <- 1
	// The bridge, pairing reader and ping loop can all observe the same close.
	return sync.OnceFunc(func() {
		cancel()
		s <- -1
	})
}

// Serialize notifications across all global and regional offers. Retry a
// failed datagram with the current state even if no more sockets change.
func watchCloudStatus(socket string) (cloudStatus, func()) {
	if socket == "" {
		return nil, func() {}
	}
	changes := make(cloudStatus, 128)
	done := make(chan struct{})
	go func() {
		defer close(done)
		active := 0
		var retry <-chan time.Time
		for {
			state := "waiting"
			if active > 0 {
				state = "ready"
			}
			retry = nil
			if err := notifyCloudStatus(socket, state); err != nil {
				retry = time.After(time.Second)
			}
			for {
				select {
				case delta, ok := <-changes:
					if !ok {
						return
					}
					wasReady := active > 0
					active += delta
					if wasReady == (active > 0) {
						continue
					}
				case <-retry:
				}
				break
			}
		}
	}()
	return changes, func() {
		close(changes)
		<-done
	}
}

func notifyCloudStatus(socket, state string) error {
	deadline := time.Now().Add(200 * time.Millisecond)
	conn, err := (&net.Dialer{Deadline: deadline}).Dial("unixgram", socket)
	if err != nil {
		return err
	}
	defer conn.Close()
	if err := conn.SetWriteDeadline(deadline); err != nil {
		return err
	}
	_, err = fmt.Fprintf(conn, "STATUS=PAC relay %s %d", state, os.Getpid())
	return err
}
