package sshd

// 文件传输的活动记录（pac-node/docs/screen-protocol-v2.md 第 8 节）：sftp 子系统里每个打开过的文件，
// 关闭时（或者连接断开时）记一行 {"event":"file","direction":"upload|download","path":…,"bytes":…}。
//
// 不换掉 pkg/sftp 的服务端（路径、改名、stat、Windows 路径的行为都保持原样），只看经过通道的 SFTP 包：
// 客户端的 OPEN、READ、WRITE、CLOSE 和服务端回的 HANDLE、DATA、STATUS。每个包只看开头的几个字段，
// 文件内容不缓存、不记录。

import (
	"encoding/binary"
	"io"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// SFTP 包类型（draft-ietf-secsh-filexfer-02）。
const (
	fxpOpen   = 3
	fxpClose  = 4
	fxpRead   = 5
	fxpWrite  = 6
	fxpStatus = 101
	fxpHandle = 102
	fxpData   = 103

	fxfWrite = 0x2

	// maxPathBytes 是记录的文件名最长多少字节，比任何系统的路径上限都长。
	maxPathBytes = 128 << 10

	// maxSFTPPacket 是包长的上限（pkg/sftp 的数据包最多约 256 KiB，这里留足余量）；
	// 更长的说明不是 SFTP，不再看了。
	maxSFTPPacket = 4 << 20
)

// 方向。
const (
	DirectionUpload   = "upload"
	DirectionDownload = "download"
)

// transfer 是一个打开着的文件。字节数按传过的文件区间算（最低起点到最高终点）：客户端会发重叠的读
// （io.ReadAll 扩缓冲时），按包累加会多算。
type transfer struct {
	path   string
	upload bool
	lo, hi int64
	any    bool
	// seq 是打开的先后，断开时按它的顺序记。
	seq int
}

func (t *transfer) add(off, n int64) {
	if n <= 0 {
		return
	}
	if !t.any || off < t.lo {
		t.lo = off
	}
	if !t.any || off+n > t.hi {
		t.hi = off + n
	}
	t.any = true
}

func (t *transfer) bytes() int64 {
	if !t.any {
		return 0
	}
	return t.hi - t.lo
}

type ioReq struct {
	handle string
	off    int64
	n      int64
}

// fileTransfers 把两个方向的包对起来，算出每个文件传了多少字节。
type fileTransfers struct {
	home   string
	record func(path, direction string, bytes int64, interrupted bool)

	mu     sync.Mutex
	opens  map[uint32]transfer
	reads  map[uint32]ioReq
	writes map[uint32]ioReq
	closes map[uint32]string
	files  map[string]*transfer
	seq    int
}

func newFileTransfers(home string, record func(path, direction string, bytes int64, interrupted bool)) *fileTransfers {
	return &fileTransfers{
		home: home, record: record,
		opens: map[uint32]transfer{}, reads: map[uint32]ioReq{}, writes: map[uint32]ioReq{},
		closes: map[uint32]string{}, files: map[string]*transfer{},
	}
}

// resolve 把相对路径按工作目录（家目录）补全，和服务端打开的是同一个文件。
func (f *fileTransfers) resolve(p string) string {
	if p == "" {
		return f.home
	}
	if strings.HasPrefix(p, "/") || filepath.IsAbs(p) || (len(p) >= 2 && p[1] == ':') {
		return p
	}
	return filepath.Join(f.home, filepath.FromSlash(p))
}

func (f *fileTransfers) emit(t *transfer, interrupted bool) {
	dir := DirectionDownload
	if t.upload {
		dir = DirectionUpload
	}
	f.record(t.path, dir, t.bytes(), interrupted)
}

// fromClient 是客户端发来的一个包（payload 是类型字节之后的开头部分）。
func (f *fileTransfers) fromClient(typ byte, p []byte) {
	r := reader{b: p}
	id, ok := r.u32()
	if !ok {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch typ {
	case fxpOpen:
		name, ok1 := r.str()
		flags, ok2 := r.u32()
		if ok1 && ok2 {
			f.opens[id] = transfer{path: f.resolve(name), upload: flags&fxfWrite != 0}
		}
	case fxpRead:
		h, ok1 := r.str()
		off, ok2 := r.u64()
		if ok1 && ok2 && f.files[h] != nil && off <= 1<<62 {
			f.reads[id] = ioReq{handle: h, off: int64(off)}
		}
	case fxpWrite:
		h, ok1 := r.str()
		off, ok2 := r.u64()
		n, ok3 := r.u32()
		if ok1 && ok2 && ok3 && f.files[h] != nil && off <= 1<<62 {
			f.writes[id] = ioReq{handle: h, off: int64(off), n: int64(n)}
		}
	case fxpClose:
		if h, ok := r.str(); ok && f.files[h] != nil {
			f.closes[id] = h
		}
	}
}

// fromServer 是服务端回的一个包。
func (f *fileTransfers) fromServer(typ byte, p []byte) {
	r := reader{b: p}
	id, ok := r.u32()
	if !ok {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch typ {
	case fxpHandle:
		if t, ok := f.opens[id]; ok {
			delete(f.opens, id)
			if h, ok := r.str(); ok {
				if old := f.files[h]; old != nil {
					// 同一个句柄被重用：上一个文件没见到关闭，先记下。
					f.emit(old, true)
				}
				f.seq++
				t := t
				t.seq = f.seq
				f.files[h] = &t
			}
		}
	case fxpData:
		if rq, ok := f.reads[id]; ok {
			delete(f.reads, id)
			if n, ok := r.u32(); ok && f.files[rq.handle] != nil {
				f.files[rq.handle].add(rq.off, int64(n))
			}
		}
	case fxpStatus:
		code, _ := r.u32()
		delete(f.opens, id)
		delete(f.reads, id)
		if w, ok := f.writes[id]; ok {
			delete(f.writes, id)
			if code == 0 && f.files[w.handle] != nil {
				f.files[w.handle].add(w.off, w.n)
			}
		}
		if h, ok := f.closes[id]; ok {
			delete(f.closes, id)
			if t := f.files[h]; t != nil {
				delete(f.files, h)
				f.emit(t, false)
			}
		}
	}
}

// finish 在 sftp 会话结束时调用：还开着的文件按已经传了的字节数记一行（中途断开）。
func (f *fileTransfers) finish() {
	f.mu.Lock()
	defer f.mu.Unlock()
	open := make([]*transfer, 0, len(f.files))
	for h, t := range f.files {
		open = append(open, t)
		delete(f.files, h)
	}
	sort.Slice(open, func(i, j int) bool { return open[i].seq < open[j].seq })
	for _, t := range open {
		f.emit(t, true)
	}
}

type reader struct{ b []byte }

func (r *reader) u32() (uint32, bool) {
	if len(r.b) < 4 {
		return 0, false
	}
	v := binary.BigEndian.Uint32(r.b)
	r.b = r.b[4:]
	return v, true
}

func (r *reader) u64() (uint64, bool) {
	if len(r.b) < 8 {
		return 0, false
	}
	v := binary.BigEndian.Uint64(r.b)
	r.b = r.b[8:]
	return v, true
}

func (r *reader) str() (string, bool) {
	n, ok := r.u32()
	if !ok || uint32(len(r.b)) < n {
		return "", false
	}
	s := string(r.b[:n])
	r.b = r.b[n:]
	return s, true
}

// packetScanner 把一个方向的字节流切成 SFTP 包，每个包只留开头（prefixFor 决定多长）交给 onPacket。
type packetScanner struct {
	onPacket func(typ byte, prefix []byte)

	hdr       [5]byte
	hdrN      int
	typ       byte
	remaining int64
	want      int
	prefix    []byte
	emitted   bool
	broken    bool
}

// prefixFor 是每种包要看的开头长度：OPEN 要文件名，WRITE 要句柄和长度，DATA 只要长度。
func prefixFor(typ byte) int {
	switch typ {
	case fxpOpen:
		// 整个 OPEN 包（文件名可以很长：Windows 的长路径能到 32767 个字符）；缓冲只按包的实际长度分配。
		return 4 + 4 + maxPathBytes + 4
	case fxpData:
		return 4 + 4
	case fxpRead, fxpWrite, fxpClose, fxpHandle, fxpStatus:
		return 4 + 4 + 256 + 8 + 4
	}
	return 0
}

func (s *packetScanner) feed(b []byte) {
	for len(b) > 0 && !s.broken {
		if s.hdrN < len(s.hdr) {
			n := copy(s.hdr[s.hdrN:], b)
			s.hdrN += n
			b = b[n:]
			if s.hdrN < len(s.hdr) {
				return
			}
			length := binary.BigEndian.Uint32(s.hdr[:4])
			if length == 0 || length > maxSFTPPacket {
				// 不像 SFTP：之后都不看了（服务端自己会报错断开）。
				s.broken = true
				return
			}
			s.typ = s.hdr[4]
			s.remaining = int64(length) - 1
			s.want = prefixFor(s.typ)
			if int64(s.want) > s.remaining {
				s.want = int(s.remaining)
			}
			s.prefix = s.prefix[:0]
			s.emitted = false
		}
		if len(s.prefix) < s.want {
			n := min(s.want-len(s.prefix), len(b))
			s.prefix = append(s.prefix, b[:n]...)
			b = b[n:]
			s.remaining -= int64(n)
		}
		if len(s.prefix) == s.want && !s.emitted {
			s.emitted = true
			s.onPacket(s.typ, s.prefix)
		}
		if s.remaining > 0 {
			n := int64(len(b))
			if n > s.remaining {
				n = s.remaining
			}
			b = b[n:]
			s.remaining -= n
		}
		if s.remaining == 0 && s.emitted {
			s.hdrN = 0
		}
	}
}

// observedSFTP 是交给 sftp 服务端的通道：读到的是客户端的包，写出的是服务端的包。
type observedSFTP struct {
	io.ReadWriteCloser
	client, server packetScanner
}

func newObservedSFTP(rwc io.ReadWriteCloser, t *fileTransfers) *observedSFTP {
	o := &observedSFTP{ReadWriteCloser: rwc}
	o.client.onPacket = t.fromClient
	o.server.onPacket = t.fromServer
	return o
}

func (o *observedSFTP) Read(p []byte) (int, error) {
	n, err := o.ReadWriteCloser.Read(p)
	if n > 0 {
		o.client.feed(p[:n])
	}
	return n, err
}

// Write 先交给记录器再送出去：客户端一收到 HANDLE 就可能发 WRITE、READ、CLOSE，
// 记录器必须在那之前就知道这个句柄。写失败时多看了一个没送出去的包，连接随后就断，没有害处。
func (o *observedSFTP) Write(p []byte) (int, error) {
	o.server.feed(p)
	return o.ReadWriteCloser.Write(p)
}
