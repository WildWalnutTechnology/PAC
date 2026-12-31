package channel

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"

	pb "github.com/wuzihuang/pac/pac-node/gen/pacnodev1"
	"github.com/wuzihuang/pac/pac-node/internal/caps"
)

// duplex 是一条设备打开的双向数据流（终端流、转发流）。
// 第一块带 stream_id 和 hello（meta），之后双方各自按 seq 递增发块；
// 一方不再发送时发一块 eof=true。云电脑结束调用时 Recv 返回 io.EOF。
type duplex struct {
	st     pb.NodeChannel_DataClient
	id     string
	cancel context.CancelFunc

	sendMu sync.Mutex
	seq    uint64
	closed bool

	frames chan *caps.Frame
	done   chan struct{}
	err    error
}

// Duplex 打开一条双向数据流（caps.Streams）。
func (c *Client) Duplex(ctx context.Context, streamID, hello string) (caps.Duplex, error) {
	st, done, err := c.openData(ctx)
	if err != nil {
		return nil, err
	}
	d := &duplex{st: st, id: streamID, cancel: done, frames: make(chan *caps.Frame, 64), done: make(chan struct{})}
	if err := d.Send(nil, hello, false); err != nil {
		done()
		return nil, err
	}
	go d.readLoop()
	return d, nil
}

func (d *duplex) readLoop() {
	defer close(d.done)
	defer close(d.frames)
	for {
		ch, err := d.st.Recv()
		if err != nil {
			if !errors.Is(err, io.EOF) {
				d.err = err
			}
			return
		}
		d.frames <- &caps.Frame{Data: ch.Data, Meta: ch.Meta, EOF: ch.Eof}
	}
}

func (d *duplex) Send(data []byte, meta string, eof bool) error {
	d.sendMu.Lock()
	defer d.sendMu.Unlock()
	if d.closed {
		return errors.New("stream closed")
	}
	err := d.st.Send(&pb.Chunk{StreamId: d.id, Seq: d.seq, Data: data, Meta: meta, Eof: eof})
	d.seq++
	return err
}

func (d *duplex) Recv() (*caps.Frame, error) {
	f, ok := <-d.frames
	if !ok {
		if d.err != nil {
			return nil, d.err
		}
		return nil, io.EOF
	}
	return f, nil
}

// Close 关闭发送方向，等云电脑结束调用（最多 5 秒），然后释放。
func (d *duplex) Close() error {
	d.sendMu.Lock()
	if !d.closed {
		d.closed = true
		d.st.CloseSend()
	}
	d.sendMu.Unlock()
	select {
	case <-d.done:
	case <-time.After(5 * time.Second):
	}
	d.cancel()
	return nil
}
