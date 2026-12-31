package channel

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"

	pb "github.com/wuzihuang/pac/pac-node/gen/pacnodev1"
)

// ChunkSize 是文件流每块的大小。
const ChunkSize = 256 << 10

// ChunkStream 是 Data 调用的客户端一侧（pb.NodeChannel_DataClient 满足它）。
type ChunkStream interface {
	Send(*pb.Chunk) error
	Recv() (*pb.Chunk, error)
	CloseSend() error
}

// ErrSHA256Mismatch 表示整条流的哈希对不上。
var ErrSHA256Mismatch = errors.New("sha256 mismatch")

// SendStream 把 r 的内容按 256 KiB 分块发到 st（设备 → 云电脑）。
// 每块都带 stream_id，seq 从 0 递增；最后一块 eof=true，带整条流的 SHA-256（hex），
// 最后一块也可以带数据（文件为空时只有这一块，没有数据）。
// 发完后关闭发送方向，等云电脑结束这次调用：云电脑可以回一块 eof=true 的确认，带它算出的 sha256，
// 对不上返回 ErrSHA256Mismatch。云电脑以错误结束调用时返回该错误。
func SendStream(st ChunkStream, streamID string, r io.Reader) (int64, string, error) {
	h := sha256.New()
	var seq uint64
	var n int64
	buf := make([]byte, ChunkSize)
	var pending []byte
	have := false
	for {
		k, rerr := io.ReadFull(r, buf)
		if k > 0 {
			if have {
				if err := st.Send(&pb.Chunk{StreamId: streamID, Seq: seq, Data: pending}); err != nil {
					return n, "", err
				}
				seq++
			}
			pending = append(pending[:0:0], buf[:k]...)
			have = true
			h.Write(buf[:k])
			n += int64(k)
		}
		if rerr == io.EOF || rerr == io.ErrUnexpectedEOF {
			break
		}
		if rerr != nil {
			return n, "", rerr
		}
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if err := st.Send(&pb.Chunk{StreamId: streamID, Seq: seq, Data: pending, Eof: true, Sha256: sum}); err != nil {
		return n, "", err
	}
	if err := st.CloseSend(); err != nil {
		return n, "", err
	}
	for {
		c, err := st.Recv()
		if err == io.EOF {
			return n, sum, nil
		}
		if err != nil {
			return n, "", err
		}
		if c.Eof && c.Sha256 != "" && !strings.EqualFold(c.Sha256, sum) {
			return n, "", fmt.Errorf("%w: cloud got %s, sent %s", ErrSHA256Mismatch, c.Sha256, sum)
		}
	}
}

// ReceiveStream 接收一条云电脑 → 设备的流，写进 w。
// 设备先发一块只带 stream_id 的空块（seq 0，eof=false）让云电脑知道是哪条流，
// 然后读云电脑发来的块：seq 从 0 连续递增，直到 eof=true；eof 那块带 sha256 时必须一致。
// 收完后设备回一块 eof=true、带它算出的 sha256 的确认，然后关闭发送方向。
func ReceiveStream(st ChunkStream, streamID string, w io.Writer) (int64, string, error) {
	if err := st.Send(&pb.Chunk{StreamId: streamID}); err != nil {
		return 0, "", err
	}
	h := sha256.New()
	var n int64
	var want uint64
	for {
		c, err := st.Recv()
		if err == io.EOF {
			return n, "", errors.New("stream ended before eof")
		}
		if err != nil {
			return n, "", err
		}
		if c.StreamId != "" && c.StreamId != streamID {
			return n, "", fmt.Errorf("unexpected stream id %q", c.StreamId)
		}
		if c.Seq != want {
			return n, "", fmt.Errorf("chunk seq %d, want %d", c.Seq, want)
		}
		want++
		if len(c.Data) > 0 {
			if _, err := w.Write(c.Data); err != nil {
				return n, "", err
			}
			h.Write(c.Data)
			n += int64(len(c.Data))
		}
		if c.Eof {
			sum := hex.EncodeToString(h.Sum(nil))
			if c.Sha256 != "" && !strings.EqualFold(c.Sha256, sum) {
				return n, "", fmt.Errorf("%w: got %s, cloud says %s", ErrSHA256Mismatch, sum, c.Sha256)
			}
			st.Send(&pb.Chunk{StreamId: streamID, Seq: 1, Eof: true, Sha256: sum})
			st.CloseSend()
			// 等云电脑结束调用
			for {
				if _, err := st.Recv(); err != nil {
					break
				}
			}
			return n, sum, nil
		}
	}
}
