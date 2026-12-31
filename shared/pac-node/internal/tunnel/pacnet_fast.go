package tunnel

import (
	"encoding/binary"
	"io"
	"math/rand/v2"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pion/datachannel"
	"github.com/pion/interceptor"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"

	"github.com/wuzihuang/pac/pac-node/internal/faststream"
)

// 远程屏幕的快速通道：画面和键鼠走 internal/faststream，数据报装在 RTP 里，由同一条 WebRTC 连接的
// SRTP 加密。SCTP 数据通道只留着做授权、端口检查和断开通知，规则和原来一样。
//
// 双方都在 SDP 里带上名为 fastStreamName 的媒体流才启用。旧节点会照常应答这一段，但没有这个名字，
// 于是仍用原来的数据通道。

const (
	fastStreamName = "pac-fast-1"
	fastProtocol   = fastStreamName + "/"
	// legacyChannelFile 放在状态目录里时关掉快速通道，建下一条连接时生效。
	legacyChannelFile = "screen-legacy-channel"
	fastPayloadType   = 96
)

func (n *pacNet) fastEnabled() bool {
	if os.Getenv("PAC_NET_FAST_SCREEN") == "off" {
		return false
	}
	_, err := os.Stat(filepath.Join(filepath.Dir(n.file), legacyChannelFile))
	return err != nil
}

// offersFast：只有设备之间才有远程屏幕。名单里还没有的对端可能是刚入网的手机，先带上。
func (n *pacNet) offersFast(peerID string) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.self.Kind != "device" {
		return false
	}
	for _, p := range n.peers {
		if p.ID == peerID {
			return p.Kind == "device" && n.fastEnabled()
		}
	}
	return n.fastEnabled()
}

// screenMedia 只登记一种编码：里面装的不是视频，编码名只是为了让新旧两端的 SDP 对得上。
// 不装 pion 默认的拦截器，重传和反馈由 faststream 自己做。
func screenMedia() ([]func(*webrtc.API), error) {
	media := &webrtc.MediaEngine{}
	err := media.RegisterCodec(webrtc.RTPCodecParameters{
		RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000},
		PayloadType:        fastPayloadType,
	}, webrtc.RTPCodecTypeVideo)
	return []func(*webrtc.API){webrtc.WithMediaEngine(media), webrtc.WithInterceptorRegistry(&interceptor.Registry{})}, err
}

// fastMux 把一条 WebRTC 连接上的媒体流分给多条远程屏幕连接，每个数据报前面是 4 字节的流编号。
type fastMux struct {
	track *webrtc.TrackLocalStaticRTP

	mu      sync.Mutex
	peer    bool
	seq     uint16
	last    faststream.Stats // 上一条流结束时的线路估计
	lastAt  time.Time
	streams map[uint32]*faststream.Stream
}

// newFastMux 要在生成 SDP 之前调用。
func newFastMux(pc *webrtc.PeerConnection) (*fastMux, error) {
	track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}, "screen", fastStreamName)
	if err != nil {
		return nil, err
	}
	if _, err := pc.AddTrack(track); err != nil {
		return nil, err
	}
	m := &fastMux{track: track, streams: map[uint32]*faststream.Stream{}}
	pc.OnTrack(func(remote *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			p, _, err := remote.ReadRTP()
			if err != nil {
				return
			}
			if len(p.Payload) <= 4 {
				continue
			}
			m.mu.Lock()
			s := m.streams[binary.BigEndian.Uint32(p.Payload)]
			m.mu.Unlock()
			if s != nil {
				s.Input(p.Payload[4:])
			}
		}
	})
	return m, nil
}

func (m *fastMux) setRemote(sdp string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.peer = strings.Contains(sdp, "msid:"+fastStreamName+" ")
}

// protocol 是拨号方给新通道选的协议名；对端不支持时为空。
func (m *fastMux) protocol(port int) string {
	if m == nil || port != screenPort {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.peer {
		return ""
	}
	for {
		id := rand.Uint32()
		if m.streams[id] == nil {
			return fastProtocol + strconv.FormatUint(uint64(id), 16)
		}
	}
}

func (m *fastMux) send(id uint32, p []byte) error {
	payload := make([]byte, 4+len(p))
	binary.BigEndian.PutUint32(payload, id)
	copy(payload[4:], p)
	m.mu.Lock()
	m.seq++
	seq := m.seq
	m.mu.Unlock()
	return m.track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: seq}, Payload: payload})
}

// fastConn 是一条走快速通道的连接。数据通道关掉就是连接断了。
type fastConn struct {
	*faststream.Stream
	local, remote net.Addr
	usage         *peerUsage
	released      func()
}

// Close 立即归还线路占用，已写入的数据由流在后台送完。
func (c *fastConn) Close() error {
	c.released()
	return c.Stream.Close()
}

// open 按 protocol 里的编号开一条流。不是快速通道的协议名时返回 nil。
func (m *fastMux) open(protocol string, rw datachannel.ReadWriteCloserDeadliner, local, remote net.Addr, released func()) *fastConn {
	name, ok := strings.CutPrefix(protocol, fastProtocol)
	id, err := strconv.ParseUint(name, 16, 32)
	if !ok || err != nil || m == nil {
		return nil
	}
	key := uint32(id)
	release := sync.OnceFunc(func() {
		if released != nil {
			released()
		}
	})
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.streams[key] != nil {
		return nil
	}
	var last faststream.Stats
	if time.Since(m.lastAt) < time.Minute {
		last = m.last
	}
	var s *faststream.Stream
	s = faststream.New(func(p []byte) error { return m.send(key, p) }, func() {
		st := s.Stats()
		m.mu.Lock()
		m.last, m.lastAt = st, time.Now()
		delete(m.streams, key)
		m.mu.Unlock()
		rw.Close()
		release()
	}, last)
	m.streams[key] = s
	go func() {
		buf := make([]byte, 256)
		for {
			if _, err := rw.Read(buf); err != nil {
				s.Abort(io.EOF)
				return
			}
		}
	}()
	return &fastConn{Stream: s, local: local, remote: remote, released: release}
}

func (c *fastConn) Read(p []byte) (int, error) {
	n, err := c.Stream.Read(p)
	if c.usage != nil {
		c.usage.rx.Add(int64(n))
	}
	return n, err
}

func (c *fastConn) Write(p []byte) (int, error) {
	n, err := c.Stream.Write(p)
	if c.usage != nil {
		c.usage.tx.Add(int64(n))
	}
	return n, err
}

func (c *fastConn) LocalAddr() net.Addr  { return c.local }
func (c *fastConn) RemoteAddr() net.Addr { return c.remote }

var _ net.Conn = (*fastConn)(nil)
