// Package faststream 是远程屏幕用的低延迟可靠字节流，跑在会丢包、会乱序的数据报上。
//
// SCTP 数据通道丢一个包就把后面的画面全挡住，等一次往返补发，还把发送窗口减半。这里换三件事：
//   - 每一小批包带 Reed-Solomon 冗余，零星丢包当场补回，不等往返；
//   - 补不回的包按包号选择性重传，重传也带冗余；
//   - 发送窗口看排队时延，不因为零星丢包收缩。
//
// 上层看到的仍是有序、不缺字节的 net.Conn 语义，远程屏幕协议和绘制确认不用改。
// 加密、身份和完整性由承载它的 WebRTC 连接（DTLS-SRTP）负责，这里不重复做。
package faststream

import (
	"encoding/binary"
	"io"
	"net"
	"os"
	"sync"
	"time"

	"github.com/klauspost/reedsolomon"
)

const (
	// MaxPacket 是一个数据报的上限，加上 RTP、SRTP、TURN 和 IPv6 头仍小于 1280。
	MaxPacket = 1160

	kindData   = 1
	kindParity = 2
	kindAck    = 3
	kindPing   = 4

	// 数据和冗余包：kind u8 | pn u32 | base u32；冗余包再加 k u8 | m u8。
	dataHeader   = 9
	parityHeader = 11
	// 分片：seg u32 | flags u8 | len u16 | 数据。冗余按整个分片算，补回来的分片自带编号和长度。
	shardHeader = 7
	maxShard    = MaxPacket - parityHeader
	maxSegment  = maxShard - shardHeader
	flagFin     = 1

	maxGroup    = 24 // 一批最多几个数据包
	maxParity   = 12
	maxRanges   = 32
	groupsKept  = 128
	sendQueue   = 256 << 10 // 还没发出的字节上限，超过时 Write 等待，过时的画面留在采集端丢弃
	recvBuffer  = 4 << 20
	minWindow   = 16 * MaxPacket
	startWindow = 192 << 10 // 大约一个关键帧，跨境线路上首帧不用等几个往返
	maxWindow   = 8 << 20
	// 没有拥塞迹象时，一帧至少按这个速度发完，避免一张画面自己被匀速发送拖慢。
	burstRate  = 20e6 / 8
	minRate    = 1e6 / 8
	ackDelay   = 2 * time.Millisecond
	ackEvery   = 8
	minRTTAge  = 10 * time.Second
	roundFloor = 50 * time.Millisecond
	linger     = 3 * time.Second
	defaultRTT = 150 * time.Millisecond
	// 往返这么长时，一次重传的停顿很明显，每批多带一个冗余包。
	longRTT     = 100 * time.Millisecond
	defaultLoss = 0.01
)

type segment struct {
	data  []byte
	fin   bool
	acked bool
}

type sentPacket struct {
	at    time.Time
	seg   uint32
	end   uint32 // 这一批最后一个包的下一个包号；0 是这一批还没封口
	size  int
	data  bool // false 是冗余包
	state uint8
}

const (
	inFlight = iota
	delivered
	lost
)

type recvGroup struct {
	base   uint32
	shards [maxGroup + maxParity][]byte
	k, m   int
	size   int
	have   int
	done   bool
}

type pnRange struct{ lo, hi uint32 } // 两端都含

// Stats 是诊断用的快照。
type Stats struct {
	RTT, MinRTT time.Duration
	Loss        float64
	Window      int
	Resent      uint64
	Recovered   uint64
	Parity      uint64
	Packets     uint64
}

// Stream 是一条双向流，实现 net.Conn 除地址外的部分。
type Stream struct {
	send func([]byte) error
	done func()

	wake   chan struct{}
	dead   chan struct{}
	once   sync.Once
	readC  *sync.Cond
	writeC *sync.Cond

	mu sync.Mutex

	// 发送
	segs     []segment // 从 segBase 起、还没被连续确认的分片
	segBase  uint32
	segNext  uint32 // 下一个首次发送的分片
	queued   int    // 首次发送前的字节
	resend   []uint32
	limit    uint32 // 对端愿意收到哪个分片之前
	sent     []sentPacket
	sentBase uint32
	pn       uint32
	group    [][]byte
	groupAt  uint32
	largest  int64 // 对端确认过的最大包号，-1 是还没有
	flight   int
	pacedTo  time.Time
	probeAt  time.Time
	probes   int
	closing  time.Time
	finished bool

	// 拥塞和丢包估计
	srtt, rttvar time.Duration
	minRTT       time.Duration
	minRTTAt     time.Time
	window       int
	startup      bool
	congested    bool
	limited      bool // 本轮发送受过窗口限制，否则是没有更多数据可发
	roundAt      time.Time
	roundRTT     time.Duration
	roundN       int
	roundBytes   int
	roundLost    int
	roundPackets int
	loss         float64
	lossLost     int
	lossTotal    int
	remoteFixed  uint32

	// 接收
	next      uint32
	pending   map[uint32]segment
	ready     []byte
	buffered  int
	eof       bool
	ranges    []pnRange // 从新到旧
	groups    []*recvGroup
	fixed     uint32
	ackBy     time.Time
	ackCount  int
	largestAt time.Time
	told      uint32

	err           error
	readBy        time.Time
	writeBy       time.Time
	readT, writeT *time.Timer
	stats         Stats
	codecs        map[[2]int]reedsolomon.Encoder
}

// New 开始一条流。send 发一个不超过 MaxPacket 的数据报，不能保留切片；done 在流完全结束后调用一次。
//
// last 是同一条线路上前一条流的 Stats，零值表示没有。沿用它的窗口和丢包率，重新打开画面时不必再从头试探。
func New(send func([]byte) error, done func(), last Stats) *Stream {
	s := &Stream{
		send: send, done: done, wake: make(chan struct{}, 1), dead: make(chan struct{}),
		limit: recvBuffer / maxSegment, largest: -1, window: startWindow, startup: true, loss: defaultLoss,
		pending: map[uint32]segment{}, codecs: map[[2]int]reedsolomon.Encoder{},
	}
	if last.Window > 0 {
		s.window, s.loss = max(startWindow, last.Window), last.Loss
	}
	s.readC, s.writeC = sync.NewCond(&s.mu), sync.NewCond(&s.mu)
	go s.run()
	return s
}

func (s *Stream) kick() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Stats 返回当前的线路估计。
func (s *Stream) Stats() Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.stats
	st.RTT, st.MinRTT, st.Loss, st.Window, st.Recovered = s.srtt, s.minRTT, s.loss, s.window, uint64(s.remoteFixed)
	return st
}

func (s *Stream) Read(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for len(s.ready) == 0 {
		switch {
		case !s.closing.IsZero():
			return 0, net.ErrClosed
		case s.eof:
			return 0, io.EOF
		case s.err != nil:
			return 0, s.err
		case expired(s.readBy):
			return 0, os.ErrDeadlineExceeded
		case len(p) == 0:
			return 0, nil
		}
		s.readC.Wait()
	}
	n := copy(p, s.ready)
	s.ready = s.ready[n:]
	s.buffered -= n
	if len(s.ready) == 0 {
		s.ready = nil
	}
	// 窗口快用完时，读出数据后主动告诉对端。
	if s.recvLimit()-s.told > recvBuffer/maxSegment/4 {
		s.ackBy = time.Now()
		s.kick()
	}
	return n, nil
}

func (s *Stream) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	written := 0
	for len(p) > 0 {
		for s.queued >= sendQueue && s.err == nil && s.closing.IsZero() && !expired(s.writeBy) {
			s.writeC.Wait()
		}
		switch {
		case s.err != nil:
			return written, s.err
		case !s.closing.IsZero():
			return written, net.ErrClosed
		case expired(s.writeBy):
			return written, os.ErrDeadlineExceeded
		}
		for len(p) > 0 && s.queued < sendQueue {
			// 接着填没发出的最后一个分片。
			if last := len(s.segs) - 1; last >= 0 && s.segBase+uint32(last) >= s.segNext && len(s.segs[last].data) < maxSegment {
				n := min(maxSegment-len(s.segs[last].data), len(p))
				s.segs[last].data = append(s.segs[last].data, p[:n]...)
				p, written, s.queued = p[n:], written+n, s.queued+n
				continue
			}
			n := min(maxSegment, len(p))
			s.segs = append(s.segs, segment{data: append(make([]byte, 0, n), p[:n]...)})
			p, written, s.queued = p[n:], written+n, s.queued+n
		}
		s.kick()
	}
	return written, nil
}

// Close 停止读写，在后台把已写入的数据送完（最多 linger），再结束。
func (s *Stream) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closing.IsZero() {
		return nil
	}
	s.closing = time.Now()
	s.segs = append(s.segs, segment{fin: true})
	s.readC.Broadcast()
	s.writeC.Broadcast()
	s.kick()
	return nil
}

// Abort 立即结束：承载它的连接已经断了。已收到的数据仍可读完。
func (s *Stream) Abort(err error) {
	s.mu.Lock()
	if s.err == nil {
		s.err = err
	}
	s.readC.Broadcast()
	s.writeC.Broadcast()
	s.mu.Unlock()
	s.once.Do(func() { close(s.dead) })
}

func expired(t time.Time) bool { return !t.IsZero() && !time.Now().Before(t) }

func deadline(old *time.Timer, t time.Time, c *sync.Cond) *time.Timer {
	if old != nil {
		old.Stop()
	}
	c.Broadcast()
	if t.IsZero() {
		return nil
	}
	return time.AfterFunc(time.Until(t), func() {
		c.L.Lock()
		c.Broadcast()
		c.L.Unlock()
	})
}

func (s *Stream) SetReadDeadline(t time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.readBy, s.readT = t, deadline(s.readT, t, s.readC)
	return nil
}

func (s *Stream) SetWriteDeadline(t time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.writeBy, s.writeT = t, deadline(s.writeT, t, s.writeC)
	return nil
}

func (s *Stream) run() {
	defer s.done()
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	for {
		out, wait, end := s.step(time.Now())
		for _, p := range out {
			// 发送失败等同于丢包：由重传处理，连接真断了时承载方会 Abort。
			_ = s.send(p)
		}
		if end {
			s.Abort(net.ErrClosed)
			return
		}
		timer.Reset(wait)
		select {
		case <-s.wake:
		case <-timer.C:
		case <-s.dead:
			return
		}
	}
}

// step 决定现在发什么，以及最迟多久后再看一次。
func (s *Stream) step(now time.Time) (out [][]byte, wait time.Duration, end bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closing.IsZero() && (len(s.segs) == 0 || now.Sub(s.closing) > linger) {
		return s.ackDue(nil, now), 0, true
	}
	s.detectLoss(now)
	s.probe(now)
	next := now.Add(time.Second)
	out = s.ackDue(out, now)
	for {
		seg, again, ok := s.nextSegment()
		if !ok {
			if len(s.group) > 0 {
				out = s.closeGroup(out, now)
			}
			break
		}
		// 探测包不受窗口限制，否则整窗丢光后没有东西能触发确认。
		if s.flight >= s.window && !(again && s.probes > 0) {
			s.limited = true
			if len(s.group) > 0 {
				out = s.closeGroup(out, now)
			}
			break
		}
		if ahead := s.pacedTo.Sub(now); ahead > ackDelay {
			next = now.Add(ahead - ackDelay/2)
			break
		}
		if again {
			s.resend = s.resend[1:]
			s.stats.Resent++
		} else {
			s.segNext++
			s.queued -= len(s.at(seg).data)
			s.writeC.Broadcast()
		}
		out = s.emit(out, seg, now)
		if len(s.group) == maxGroup {
			out = s.closeGroup(out, now)
		}
	}
	for _, t := range []time.Time{s.ackBy, s.probeAt, s.lossAt(now)} {
		if !t.IsZero() && t.Before(next) {
			next = t
		}
	}
	if !s.closing.IsZero() {
		next = minTime(next, s.closing.Add(linger+time.Millisecond))
	}
	return out, max(time.Until(next), 200*time.Microsecond), false
}

func minTime(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}

func (s *Stream) at(seg uint32) *segment { return &s.segs[seg-s.segBase] }

func (s *Stream) nextSegment() (seg uint32, again, ok bool) {
	for len(s.resend) > 0 {
		if seg = s.resend[0]; seg >= s.segBase && !s.at(seg).acked {
			return seg, true, true
		}
		s.resend = s.resend[1:]
	}
	if s.segNext < s.segBase+uint32(len(s.segs)) && s.segNext < s.limit {
		return s.segNext, false, true
	}
	return 0, false, false
}

func (s *Stream) emit(out [][]byte, seg uint32, now time.Time) [][]byte {
	if len(s.group) == 0 {
		s.groupAt = s.pn
	}
	g := s.at(seg)
	p := make([]byte, dataHeader+shardHeader+len(g.data))
	p[0] = kindData
	binary.BigEndian.PutUint32(p[1:], s.pn)
	binary.BigEndian.PutUint32(p[5:], s.groupAt)
	shard := p[dataHeader:]
	binary.BigEndian.PutUint32(shard, seg)
	if g.fin {
		shard[4] = flagFin
	}
	binary.BigEndian.PutUint16(shard[5:], uint16(len(g.data)))
	copy(shard[shardHeader:], g.data)
	s.group = append(s.group, shard)
	return s.push(out, p, sentPacket{seg: seg, data: true}, now)
}

func (s *Stream) push(out [][]byte, p []byte, rec sentPacket, now time.Time) [][]byte {
	rec.at, rec.size = now, len(p)
	s.sent = append(s.sent, rec)
	s.pn++
	s.flight += len(p)
	s.stats.Packets++
	s.pacedTo = maxTime(s.pacedTo, now).Add(time.Duration(float64(len(p)) / s.rate() * float64(time.Second)))
	s.probeAt = now.Add(s.probeAfter())
	return append(out, p)
}

func maxTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return b
	}
	return a
}

// rate 是匀速发送的速度（字节每秒）。有排队迹象时跟着窗口走，否则一帧尽快发完。
func (s *Stream) rate() float64 {
	base := float64(s.window) / s.rtt().Seconds()
	if s.congested {
		return max(minRate, 1.25*base)
	}
	return max(burstRate, 2.5*base)
}

func (s *Stream) rtt() time.Duration {
	if s.srtt == 0 {
		return defaultRTT
	}
	return max(s.srtt, time.Millisecond)
}

func (s *Stream) closeGroup(out [][]byte, now time.Time) [][]byte {
	k := len(s.group)
	m := s.parity(k)
	if m > 0 {
		size := 0
		for _, shard := range s.group {
			size = max(size, len(shard))
		}
		shards := make([][]byte, k+m)
		for i, shard := range s.group {
			shards[i] = padded(shard, size)
		}
		packets := make([][]byte, m)
		for i := range packets {
			p := make([]byte, parityHeader+size)
			p[0], p[9], p[10] = kindParity, byte(k), byte(m)
			packets[i], shards[k+i] = p, p[parityHeader:]
		}
		if enc := s.codec(k, m); enc != nil && enc.Encode(shards) == nil {
			for _, p := range packets {
				binary.BigEndian.PutUint32(p[1:], s.pn)
				binary.BigEndian.PutUint32(p[5:], s.groupAt)
				out = s.push(out, p, sentPacket{}, now)
				s.stats.Parity++
			}
		}
	}
	for pn := s.groupAt; pn < s.pn; pn++ {
		if i := pn - s.sentBase; pn >= s.sentBase && int(i) < len(s.sent) {
			s.sent[i].end = s.pn
		}
	}
	s.group = nil
	return out
}

func padded(shard []byte, size int) []byte {
	if len(shard) == size {
		return shard
	}
	return append(append(make([]byte, 0, size), shard...), make([]byte, size-len(shard))...)
}

func (s *Stream) codec(k, m int) reedsolomon.Encoder {
	key := [2]int{k, m}
	if enc := s.codecs[key]; enc != nil {
		return enc
	}
	// 分片很小，多开协程只增加调度时间。
	enc, err := reedsolomon.New(k, m, reedsolomon.WithMaxGoroutines(1))
	if err != nil {
		return nil
	}
	s.codecs[key] = enc
	return enc
}

// parity 是一批的冗余包数。往返长时在 baseParity 之上多带一个，把补不回来的概率再压低。
func (s *Stream) parity(k int) int {
	m := s.baseParity(k)
	if s.minRTT >= longRTT {
		m = min(m+1, maxParity)
	}
	return m
}

// baseParity 选最少的冗余，让一批里补不回来的概率低于千分之五。局域网几乎不丢包且往返很短时不加。
func (s *Stream) baseParity(k int) int {
	if s.loss < 0.001 && s.srtt > 0 && s.srtt < 8*time.Millisecond {
		return 0
	}
	p := min(0.4, max(0.005, s.loss*1.3))
	for m := 1; m < maxParity; m++ {
		n := k + m
		// P(丢失数 <= m)，二项分布。
		term := 1.0
		for range n {
			term *= 1 - p
		}
		sum := term
		for i := 1; i <= m; i++ {
			term *= float64(n-i+1) / float64(i) * p / (1 - p)
			sum += term
		}
		if 1-sum < 0.005 {
			return m
		}
	}
	return maxParity
}

func (s *Stream) probeAfter() time.Duration {
	d := 2 * defaultRTT
	if s.srtt > 0 {
		d = s.srtt + max(4*s.rttvar, 8*time.Millisecond) + 2*ackDelay
	}
	for range min(s.probes, 6) {
		d = d * 3 / 2
	}
	return min(d, time.Second)
}

// probe 处理一批包连同冗余全丢、后面又没有新数据触发确认的情况。
func (s *Stream) probe(now time.Time) {
	blocked := s.segNext >= s.limit && s.segNext < s.segBase+uint32(len(s.segs))
	if s.flight == 0 && !blocked {
		s.probeAt = time.Time{}
		s.probes = 0
		return
	}
	if s.probeAt.IsZero() {
		s.probeAt = now.Add(s.probeAfter())
	}
	if now.Before(s.probeAt) {
		return
	}
	s.probes++
	if s.probes >= 3 {
		// 换网或长时间中断：旧包不会再有回音，从小窗口重新开始。
		for i := range s.sent {
			if s.sent[i].state == inFlight {
				s.drop(&s.sent[i])
			}
		}
		s.window, s.startup = max(minWindow, s.window/2), true
	} else {
		n := 0
		for i := range s.segs {
			seg := s.segBase + uint32(i)
			if seg >= s.segNext || n == 2 {
				break
			}
			if !s.segs[i].acked {
				s.resend = append([]uint32{seg}, s.resend...)
				n++
			}
		}
	}
	if blocked && s.flight == 0 {
		s.sendPing()
	}
	s.probeAt = now.Add(s.probeAfter())
}

func (s *Stream) sendPing() { go func() { _ = s.send([]byte{kindPing}) }() }

func (s *Stream) drop(p *sentPacket) {
	p.state = lost
	s.flight -= p.size
	s.roundLost++
	s.countLoss(1, 1)
	if p.data && p.seg >= s.segBase && !s.at(p.seg).acked {
		s.resend = append(s.resend, p.seg)
	}
}

func (s *Stream) countLoss(missing, total int) {
	s.lossLost += missing
	s.lossTotal += total
	if s.lossTotal < 100 {
		return
	}
	x := float64(s.lossLost) / float64(s.lossTotal)
	// 变差时很快加冗余，变好时慢慢减。
	w := 0.1
	if x > s.loss {
		w = 0.5
	}
	s.loss += w * (x - s.loss)
	s.lossLost, s.lossTotal = 0, 0
}

func (s *Stream) lossDelay() time.Duration { return s.rtt()/4 + 2*ackDelay }

// detectLoss 把后面的包已确认、自己却没有的包判为丢失。同一批的冗余还在路上时先等。
func (s *Stream) detectLoss(now time.Time) {
	for i := range s.sent {
		p := &s.sent[i]
		pn := int64(s.sentBase) + int64(i)
		if pn >= s.largest {
			break
		}
		if p.state != inFlight {
			continue
		}
		passed := p.end != 0 && int64(p.end)+2 <= s.largest
		if passed || now.Sub(p.at) >= s.rtt()+s.lossDelay() {
			s.drop(p)
		}
	}
	s.trim()
}

func (s *Stream) lossAt(now time.Time) time.Time {
	for i := range s.sent {
		if int64(s.sentBase)+int64(i) >= s.largest {
			break
		}
		if s.sent[i].state == inFlight {
			return maxTime(s.sent[i].at.Add(s.rtt()+s.lossDelay()), now.Add(time.Millisecond))
		}
	}
	return time.Time{}
}

func (s *Stream) trim() {
	n := 0
	for n < len(s.sent) && s.sent[n].state != inFlight {
		n++
	}
	s.sent, s.sentBase = s.sent[n:], s.sentBase+uint32(n)
	n = 0
	for n < len(s.segs) && s.segs[n].acked {
		s.segs[n] = segment{}
		n++
	}
	s.segs, s.segBase = s.segs[n:], s.segBase+uint32(n)
}

// SetDeadline 同时设读写时限。
func (s *Stream) SetDeadline(t time.Time) error {
	_ = s.SetReadDeadline(t)
	return s.SetWriteDeadline(t)
}
