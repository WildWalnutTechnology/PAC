package faststream

import (
	"encoding/binary"
	"time"
)

// 确认包：kind u8 | largest u32 | delay u32（微秒）| next u32 | limit u32 | fixed u32 | n u8 | n x (lo u32, hi u32)
const ackHeader = 22

// Input 交进来一个收到的数据报。格式不对的直接丢弃。可以保留 p。
func (s *Stream) Input(p []byte) {
	if len(p) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	switch p[0] {
	case kindData, kindParity:
		s.inputPacket(p, now)
	case kindAck:
		s.inputAck(p, now)
	case kindPing:
		s.ackBy = now
	default:
		return
	}
	s.kick()
}

func (s *Stream) inputPacket(p []byte, now time.Time) {
	header := dataHeader
	if p[0] == kindParity {
		header = parityHeader
	}
	if len(p) < header+shardHeader || len(p) > MaxPacket {
		return
	}
	pn, base := binary.BigEndian.Uint32(p[1:]), binary.BigEndian.Uint32(p[5:])
	index := pn - base
	if pn < base || index >= maxGroup+maxParity {
		return
	}
	gap := len(s.ranges) > 0 && pn > s.ranges[0].hi+1
	fresh := s.record(pn, now)
	s.ackCount++
	if gap || !fresh || s.ackCount >= ackEvery {
		s.ackBy = now
	} else if s.ackBy.IsZero() {
		s.ackBy = now.Add(ackDelay)
	}
	if !fresh {
		return
	}
	g := s.recvGroup(base)
	shard := p[header:]
	if p[0] == kindData {
		if index >= maxGroup || !s.deliver(shard) {
			return
		}
	} else if g != nil {
		k, m := int(p[9]), int(p[10])
		if k == 0 || k > maxGroup || m == 0 || m > maxParity || int(index) < k || int(index) >= k+m || (g.k != 0 && (g.k != k || g.m != m)) {
			return
		}
		g.k, g.m, g.size = k, m, len(shard)
	}
	if g == nil || g.done || g.shards[index] != nil {
		return
	}
	g.shards[index] = shard
	g.have++
	if g.k != 0 && g.have >= g.k {
		s.repair(g, now)
	}
}

func (s *Stream) recvGroup(base uint32) *recvGroup {
	for i := len(s.groups) - 1; i >= 0; i-- {
		if s.groups[i].base == base {
			return s.groups[i]
		}
	}
	if len(s.groups) == groupsKept {
		if base < s.groups[0].base {
			return nil
		}
		s.groups = s.groups[1:]
	}
	g := &recvGroup{base: base}
	s.groups = append(s.groups, g)
	return g
}

func (s *Stream) repair(g *recvGroup, now time.Time) {
	g.done = true
	defer func() { g.shards = [maxGroup + maxParity][]byte{} }()
	missing := false
	shards := make([][]byte, g.k+g.m)
	for i := range shards {
		shard := g.shards[i]
		if shard == nil {
			missing = missing || i < g.k
			continue
		}
		if len(shard) > g.size {
			return
		}
		shards[i] = padded(shard, g.size)
	}
	if !missing {
		return
	}
	enc := s.codec(g.k, g.m)
	if enc == nil || enc.ReconstructData(shards) != nil {
		return
	}
	for i := range g.k {
		if g.shards[i] == nil && s.deliver(shards[i]) {
			// 补回来的包也算收到，对端不用重传；另外计数，让它知道真实的丢包率。
			s.record(g.base+uint32(i), now)
			s.fixed++
		}
	}
	s.ackBy = now
}

// deliver 收下一个分片。返回 false 表示格式不对。
func (s *Stream) deliver(shard []byte) bool {
	seg, size := binary.BigEndian.Uint32(shard), int(binary.BigEndian.Uint16(shard[5:]))
	if size > len(shard)-shardHeader {
		return false
	}
	if seg < s.next || seg >= s.next+2*recvBuffer/maxSegment || s.eof {
		return true
	}
	if _, dup := s.pending[seg]; dup {
		return true
	}
	s.pending[seg] = segment{data: shard[shardHeader : shardHeader+size], fin: shard[4]&flagFin != 0}
	s.buffered += size
	for {
		g, ok := s.pending[s.next]
		if !ok {
			return true
		}
		delete(s.pending, s.next)
		s.next++
		s.ready = append(s.ready, g.data...)
		s.eof = s.eof || g.fin
		s.readC.Broadcast()
	}
}

// record 记下收到的包号。返回 false 表示收过，或老得已经不再跟踪。
func (s *Stream) record(pn uint32, now time.Time) bool {
	r := s.ranges
	if len(r) == 0 || pn > r[0].hi {
		s.largestAt = now
	}
	i := 0
	for i < len(r) && pn < r[i].lo {
		i++
	}
	// 此时 r[i] 是第一个不高于 pn 的区间，r[i-1] 整个高于 pn。
	if i < len(r) && pn <= r[i].hi {
		return false
	}
	below := i < len(r) && pn == r[i].hi+1
	above := i > 0 && pn+1 == r[i-1].lo
	switch {
	case below && above:
		r[i-1].lo = r[i].lo
		s.ranges = append(r[:i], r[i+1:]...)
	case below:
		r[i].hi = pn
	case above:
		r[i-1].lo = pn
	case i == maxRanges:
		return false
	default:
		r = append(r, pnRange{})
		copy(r[i+1:], r[i:])
		r[i] = pnRange{pn, pn}
		s.ranges = r[:min(len(r), maxRanges)]
	}
	return true
}

func (s *Stream) recvLimit() uint32 {
	return s.next + uint32(max(0, recvBuffer-s.buffered)/maxSegment)
}

func (s *Stream) ackDue(out [][]byte, now time.Time) [][]byte {
	if s.ackBy.IsZero() || now.Before(s.ackBy) {
		return out
	}
	s.ackBy, s.ackCount = time.Time{}, 0
	s.told = s.recvLimit()
	p := make([]byte, ackHeader, ackHeader+8*len(s.ranges))
	p[0] = kindAck
	if len(s.ranges) > 0 {
		binary.BigEndian.PutUint32(p[1:], s.ranges[0].hi)
		binary.BigEndian.PutUint32(p[5:], uint32(now.Sub(s.largestAt).Microseconds()))
	}
	binary.BigEndian.PutUint32(p[9:], s.next)
	binary.BigEndian.PutUint32(p[13:], s.told)
	binary.BigEndian.PutUint32(p[17:], s.fixed)
	p[21] = byte(len(s.ranges))
	for _, r := range s.ranges {
		p = binary.BigEndian.AppendUint32(p, r.lo)
		p = binary.BigEndian.AppendUint32(p, r.hi)
	}
	return append(out, p)
}

func (s *Stream) inputAck(p []byte, now time.Time) {
	if len(p) < ackHeader || len(p) != ackHeader+8*int(p[21]) {
		return
	}
	largest := binary.BigEndian.Uint32(p[1:])
	delay := time.Duration(binary.BigEndian.Uint32(p[5:])) * time.Microsecond
	next, limit := binary.BigEndian.Uint32(p[9:]), binary.BigEndian.Uint32(p[13:])
	fixed := binary.BigEndian.Uint32(p[17:])
	if next > s.segNext || (p[21] > 0 && largest >= s.pn) {
		return
	}
	s.limit = max(s.limit, limit)
	for seg := s.segBase; seg < next; seg++ {
		s.at(seg).acked = true
	}
	news, bytes := 0, s.roundBytes
	for i := ackHeader; i < len(p); i += 8 {
		lo, hi := binary.BigEndian.Uint32(p[i:]), binary.BigEndian.Uint32(p[i+4:])
		if lo > hi || hi > largest {
			return
		}
		for pn := max(lo, s.sentBase); pn <= hi; pn++ {
			i := int(pn - s.sentBase)
			if i >= len(s.sent) {
				break
			}
			sent := &s.sent[i]
			if sent.state == delivered {
				continue
			}
			if sent.state == inFlight {
				s.flight -= sent.size
				s.roundBytes += sent.size
				news++
				if pn == largest {
					// 对端报的等待时间只用来修正，不能让结果低于见过的最小往返。
					sample := now.Sub(sent.at)
					if s.minRTT == 0 || sample-delay >= s.minRTT {
						sample -= delay
					}
					s.observeRTT(sample, now)
				}
			}
			sent.state = delivered
			if sent.data && sent.seg >= s.segBase {
				s.at(sent.seg).acked = true
			}
		}
	}
	s.largest = max(s.largest, int64(largest))
	if news > 0 {
		s.probes = 0
		if s.startup && s.limited {
			s.window = min(maxWindow, s.window+s.roundBytes-bytes)
		}
		s.probeAt = now.Add(s.probeAfter())
	}
	repaired := 0
	if fixed > s.remoteFixed {
		repaired = int(fixed - s.remoteFixed)
		s.remoteFixed = fixed
	}
	s.roundLost += repaired
	s.roundPackets += news
	s.countLoss(min(repaired, news), news)
	s.trim()
	s.round(now)
	if len(s.segs) == 0 {
		s.writeC.Broadcast()
	}
}

func (s *Stream) observeRTT(sample time.Duration, now time.Time) {
	sample = max(sample, 100*time.Microsecond)
	if s.srtt == 0 {
		s.srtt, s.rttvar = sample, sample/2
	} else {
		s.rttvar += ((s.srtt - sample).Abs() - s.rttvar) / 4
		s.srtt += (sample - s.srtt) / 8
	}
	if s.minRTT == 0 || sample <= s.minRTT || now.Sub(s.minRTTAt) > minRTTAge {
		s.minRTT, s.minRTTAt = sample, now
	}
	if s.roundN == 0 || sample < s.roundRTT {
		s.roundRTT = sample
	}
	s.roundN++
}

// round 每个往返调一次窗口。整轮最小的往返都高出基线，才算真的在排队，单次抖动不算。
// 本轮没发满窗口时，往返变长多半来自别处，按这轮送达的少量数据缩窗只会拖慢下一张大画面。
// 真是自己排的队，在途数据很快会碰到窗口，那一轮再收。
func (s *Stream) round(now time.Time) {
	if s.roundAt.IsZero() {
		s.roundAt = now
		return
	}
	elapsed := now.Sub(s.roundAt)
	if elapsed < max(roundFloor, s.srtt) || s.roundN < 4 {
		return
	}
	target := min(40*time.Millisecond, max(12*time.Millisecond, s.minRTT/4))
	lossRate := float64(s.roundLost) / float64(max(1, s.roundLost+s.roundPackets))
	heavyLoss := s.roundLost+s.roundPackets >= 40 && lossRate > 0.15
	if s.congested = s.limited && s.roundRTT-s.minRTT > target || heavyLoss; s.congested {
		s.startup = false
		carried := int(float64(s.roundBytes) / elapsed.Seconds() * s.minRTT.Seconds())
		s.window = min(s.window, max(minWindow, carried*6/5, s.window*7/10))
	} else if s.limited {
		// 起步阶段的增长在 inputAck 里逐个确认进行。
		if !s.startup {
			s.window += s.window/8 + MaxPacket
		}
		s.window = min(s.window, maxWindow)
	}
	s.limited = false
	s.roundAt, s.roundN, s.roundBytes, s.roundLost, s.roundPackets = now, 0, 0, 0, 0
}
