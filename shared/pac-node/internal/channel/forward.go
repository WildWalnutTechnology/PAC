package channel

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"time"

	pb "github.com/wuzihuang/pac/pac-node/gen/pacnodev1"
	"github.com/wuzihuang/pac/pac-node/internal/caps"
)

// addForward 在 forward.open 成功后记下借出的端口。
func (c *Client) addForward(inv *pb.Invoke, res *StoredResult) {
	var r struct {
		Port int `json:"port"`
	}
	if json.Unmarshal([]byte(res.ResultJSON), &r) != nil || r.Port == 0 {
		return
	}
	bot := ""
	if inv.Source != nil {
		bot = inv.Source.BotId
	}
	c.mu.Lock()
	c.forwards[inv.CallId] = &forward{callID: inv.CallId, port: r.Port, bot: bot, since: time.Now(), conns: map[net.Conn]struct{}{}}
	c.mu.Unlock()
}

// closeForwardLocked 停止借出一个端口：断开它所有的连接。调用方持有 c.mu。
func (c *Client) closeForwardLocked(fw *forward) {
	for conn := range fw.conns {
		conn.Close()
	}
	delete(c.forwards, fw.callID)
	c.o.Logf("channel: forward %s (port %d) closed", fw.callID, fw.port)
}

// serveForward：云电脑那边来了一条 TCP 连接（OpenStream kind=forward），接到本机端口上（2.5「转发流」）。
// 每次都按本机授权再查一遍端口。
func (c *Client) serveForward(m *pb.OpenStream) {
	c.mu.Lock()
	fw, ok := c.forwards[m.CallId]
	c.mu.Unlock()
	fail := func(msg string) {
		c.sendEvent("stream-error", map[string]string{"call_id": m.CallId, "stream_id": m.StreamId, "error": msg})
		if d, err := c.Duplex(c.rootCtx, m.StreamId, fmt.Sprintf(`{"kind":"forward","error":%q}`, msg)); err == nil {
			d.Send(nil, "", true)
			d.Close()
		}
	}
	if !ok {
		fail("no such forward (call forward.open again)")
		return
	}
	g, err := c.o.Grants.Load()
	if err != nil || !g.AllowPort(fw.port) || g.Check("forward.open", fw.bot) != nil {
		fail(fmt.Sprintf("port %d is no longer granted", fw.port))
		return
	}
	ctx, cancel := context.WithCancel(c.rootCtx)
	defer cancel()
	conn, err := caps.DialForward(ctx, fw.port)
	if err != nil {
		fail(fmt.Sprintf("dial 127.0.0.1:%d: %v", fw.port, err))
		return
	}
	c.mu.Lock()
	if _, still := c.forwards[m.CallId]; !still {
		c.mu.Unlock()
		conn.Close()
		fail("forward closed")
		return
	}
	fw.conns[conn] = struct{}{}
	c.mu.Unlock()
	defer func() {
		conn.Close()
		c.mu.Lock()
		delete(fw.conns, conn)
		c.mu.Unlock()
	}()
	d, err := c.Duplex(ctx, m.StreamId, fmt.Sprintf(`{"kind":"forward","port":%d}`, fw.port))
	if err != nil {
		return
	}
	defer d.Close()
	// 云电脑 → 本机端口
	go func() {
		for {
			f, err := d.Recv()
			if err != nil {
				conn.Close()
				return
			}
			if len(f.Data) > 0 {
				if _, err := conn.Write(f.Data); err != nil {
					conn.Close()
					return
				}
			}
			if f.EOF {
				if tc, ok := conn.(*net.TCPConn); ok {
					tc.CloseWrite()
				}
			}
		}
	}()
	// 本机端口 → 云电脑
	buf := make([]byte, 32<<10)
	for {
		n, err := conn.Read(buf)
		if n > 0 {
			if serr := d.Send(append([]byte(nil), buf[:n]...), "", false); serr != nil {
				return
			}
		}
		if err != nil {
			if err == io.EOF {
				d.Send(nil, "", true)
			}
			return
		}
	}
}
