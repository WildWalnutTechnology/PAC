package direct

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"sync"
	"time"
)

var errRTC = errors.New("screen RTC unavailable")

func serveRTCPipe(ctx context.Context, conn io.ReadWriteCloser, issue RTCIssuer, renewable bool) {
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	for serveRTCRequest(ctx, conn, issue, renewable) {
	}
}

// The only valid command is one byte. The child has no say in account,
// device, room, or token selection. V1 sends one reply then EOF. V2 prefixes
// replies with their size. Zero means retry later, EOF is terminal.
func serveRTCRequest(ctx context.Context, conn io.ReadWriter, issue RTCIssuer, renewable bool) bool {
	var request [1]byte
	if _, err := io.ReadFull(conn, request[:]); err != nil || request[0] != 1 || ctx.Err() != nil {
		return false
	}
	timed, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	data, err := issue(timed)
	defer clear(data)
	if ctx.Err() != nil || errors.Is(err, ErrScreenRTCRevoked) || len(data) > MaxRTCResponse {
		return false
	}
	if err != nil || timed.Err() != nil {
		data = nil
	}
	if renewable {
		if err := binary.Write(conn, binary.BigEndian, uint32(len(data))); err != nil {
			return false
		}
	}
	if len(data) > 0 {
		if n, err := conn.Write(data); err != nil || n != len(data) {
			return false
		}
	}
	return renewable
}

// A screen command and its proxy are each dedicated to one direct session.
// Serialize requests on that process's private inherited channel.
var workerRTC struct {
	sync.Mutex
	conn      io.ReadWriteCloser
	renewable bool
}

func RequestScreenRTC(ctx context.Context) ([]byte, error) {
	workerRTC.Lock()
	defer workerRTC.Unlock()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if workerRTC.conn == nil {
		conn, renewable := openRTCPipe()
		if conn == nil {
			return nil, ErrScreenRTCRevoked
		}
		workerRTC.conn, workerRTC.renewable = conn, renewable
	}
	conn := workerRTC.conn
	keep := false
	defer func() {
		if !keep {
			conn.Close()
			workerRTC.conn = nil
		}
	}()
	timed, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	stop := context.AfterFunc(timed, func() { conn.Close() })
	defer stop()
	if _, err := conn.Write([]byte{1}); err != nil {
		return nil, ErrScreenRTCRevoked
	}
	if workerRTC.renewable {
		var size uint32
		if binary.Read(conn, binary.BigEndian, &size) != nil || size > MaxRTCResponse {
			return nil, ErrScreenRTCRevoked
		}
		if size == 0 {
			keep = true
			return nil, errRTC
		}
		data := make([]byte, size)
		if _, err := io.ReadFull(conn, data); err != nil || ctx.Err() != nil {
			clear(data)
			return nil, ErrScreenRTCRevoked
		}
		keep = true
		return data, nil
	}
	data, err := io.ReadAll(io.LimitReader(conn, MaxRTCResponse+1))
	if err != nil || len(data) == 0 || len(data) > MaxRTCResponse || ctx.Err() != nil {
		clear(data)
		return nil, ErrScreenRTCRevoked
	}
	return data, nil
}
