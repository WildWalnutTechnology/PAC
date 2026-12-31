// Package channel 是设备通道的客户端（ARCHITECTURE 2.4–2.6、2.14）：
// 经第一跳 SSH 到云电脑，开一条到 127.0.0.1:3774 的 direct-tcpip 通道，在上面跑 gRPC。
// 一条常驻的控制流，按需的数据流都由设备打开。断线后指数退避重连并重新握手。
package channel

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"

	pb "github.com/wuzihuang/pac/pac-node/gen/pacnodev1"
	"github.com/wuzihuang/pac/pac-node/internal/caps"
	"github.com/wuzihuang/pac/pac-node/internal/grants"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
	"github.com/wuzihuang/pac/pac-node/internal/version"
)

// Options 是客户端的依赖和参数。零值字段用默认值。
type Options struct {
	Config     *Config
	SSHSigner  ssh.Signer
	SigningKey ed25519.PrivateKey
	Grants     *grants.Store
	Usage      *grants.UsageLog
	Results    *ResultCache
	Dialer     tunnel.Dialer
	Logf       func(string, ...any)
	// Pending 存等本机确认的放宽请求（默认在授权文件旁边）。
	Pending *grants.PendingStore
	// OnPending 在云电脑发来需要本机确认的放宽请求时调用（菜单栏、本机弹窗）。
	OnPending func(grants.Pending)

	BackoffMin, BackoffMax time.Duration // 默认 1s、60s
	KeepaliveInterval      time.Duration // SSH 保活，默认 15s，连续 3 次失败断开
	GrantsPoll             time.Duration // 查授权文件变化的间隔，默认 1s
	HandshakeTimeout       time.Duration // 默认 30s
	AckTimeout             time.Duration // 上传完后等云电脑结束数据流的时间，默认 60s

	// OnState 在状态变化时调用：connecting | ready | disconnected | error。
	OnState func(state string, err error)
}

// Client 是设备通道客户端。
type Client struct {
	o       Options
	hostKey ssh.PublicKey
	rootCtx context.Context

	gateway bool // 仅中继模式，协议字段沿用 gateway

	mu            sync.Mutex
	sess          *session
	inflight      map[string]*inflight
	preStreams    map[string]preStream
	streamWaiters map[string]chan struct{}
	queued        []*pb.DeviceEvent
	forwards      map[string]*forward
	stateName     string
	stateErr      string
	offlineSince  time.Time
	cloudProtocol uint32
	lastGrants    string // 上次推给云电脑的授权 JSON
	lastPending   string // 上次推给云电脑的待确认列表 JSON
}

type inflight struct {
	cap, bot string
	cancel   context.CancelCauseFunc
	src      grants.Source
	since    time.Time
	leaseID  string
	leaseTTL time.Duration
}

// forward 是一个借出的本机端口（forward.open 成功以后），云电脑每来一条 TCP 连接就开一条转发流。
type forward struct {
	callID string
	port   int
	bot    string
	since  time.Time
	conns  map[net.Conn]struct{}
}

type preStream struct {
	id string
	at time.Time
}

type session struct {
	api      pb.NodeChannelClient
	sendCh   chan *pb.NodeMsg
	ctx      context.Context
	cancel   context.CancelCauseFunc
	host     string
	path     atomic.Value // string
	lastRecv atomic.Int64
	cloudHB  atomic.Bool
}

func (s *session) send(m *pb.NodeMsg) bool {
	select {
	case s.sendCh <- m:
		return true
	case <-s.ctx.Done():
		return false
	}
}

var (
	errCancelled    = errors.New("cancelled by cloud")
	errRevoked      = errors.New("grant revoked on this device")
	errUserStopped  = errors.New("stopped by the user on this device")
	errLeaseExpired = errors.New("lease expired while disconnected")
)

// New 检查参数并返回客户端。
func New(o Options) (*Client, error) {
	if o.Config == nil || o.SSHSigner == nil || o.SigningKey == nil || o.Grants == nil || o.Results == nil || o.Dialer == nil {
		return nil, errors.New("channel: missing options")
	}
	if err := o.Config.Validate(); err != nil {
		return nil, err
	}
	hk, err := tunnel.ParseHostKey(o.Config.Cloud.HostKey)
	if err != nil {
		return nil, err
	}
	if o.Logf == nil {
		o.Logf = func(string, ...any) {}
	}
	if o.Usage == nil {
		o.Usage = grants.NewUsageLog(o.Config.StateDir)
	}
	def := func(d *time.Duration, v time.Duration) {
		if *d <= 0 {
			*d = v
		}
	}
	def(&o.BackoffMin, time.Second)
	def(&o.BackoffMax, 60*time.Second)
	def(&o.KeepaliveInterval, 15*time.Second)
	def(&o.GrantsPoll, time.Second)
	def(&o.HandshakeTimeout, 30*time.Second)
	def(&o.AckTimeout, 60*time.Second)
	if o.Pending == nil {
		o.Pending = grants.NewPendingStore(o.Grants)
	}
	// 按配置判断。自动模式的 tailnet 也会临时走中继，这时只有心跳的路径是 relay。
	route := o.Config.Route.Type
	gateway := route == "relay" || route == "ssh-jump" || route == "http-connect"
	return &Client{o: o, hostKey: hk, gateway: gateway, inflight: map[string]*inflight{}, preStreams: map[string]preStream{},
		streamWaiters: map[string]chan struct{}{}, forwards: map[string]*forward{}, stateName: "starting", offlineSince: time.Now()}, nil
}

func (c *Client) state(s string, err error) {
	c.mu.Lock()
	c.stateName, c.stateErr = s, ""
	if err != nil {
		c.stateErr = err.Error()
	}
	c.mu.Unlock()
	if c.o.OnState != nil {
		c.o.OnState(s, err)
	}
}

// Gateway 判断设备通道是否使用仅中继模式。
func (c *Client) Gateway() bool { return c.gateway }

// IsHostKeyMismatch 判断错误是否是主机公钥不一致。
func IsHostKeyMismatch(err error) bool {
	return err != nil && (errors.Is(err, tunnel.ErrHostKeyMismatch) || strings.Contains(err.Error(), tunnel.ErrHostKeyMismatch.Error()))
}

// Run 连接并保持，直到 ctx 结束。主机公钥不一致时直接返回错误，不重试。
func (c *Client) Run(ctx context.Context) error {
	c.rootCtx = ctx
	go c.o.Grants.Watch(ctx, c.o.GrantsPoll, c.onGrantsChanged)
	go c.leaseWatch(ctx)
	bo := Backoff{Min: c.o.BackoffMin, Max: c.o.BackoffMax}
	for {
		ready, err := c.runSession(ctx)
		if ctx.Err() != nil {
			return nil
		}
		if IsHostKeyMismatch(err) {
			c.o.Logf("channel: %v — refusing to connect", err)
			c.state("error", err)
			return err
		}
		if ready {
			bo.Reset()
		}
		d := bo.Next()
		c.o.Logf("channel: disconnected: %v; reconnecting in %s", err, d.Round(time.Millisecond))
		c.state("disconnected", err)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(d):
		}
	}
}

func (c *Client) current() *session {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sess
}

func (c *Client) runSession(ctx context.Context) (ready bool, err error) {
	cfg := c.o.Config
	c.state("connecting", nil)
	addr := net.JoinHostPort(cfg.Cloud.Host, strconv.Itoa(cfg.Cloud.Port))
	dctx, dcancel := context.WithTimeout(ctx, 30*time.Second)
	conn, err := c.o.Dialer.DialContext(dctx, "tcp", addr)
	dcancel()
	if err != nil {
		return false, fmt.Errorf("dial %s: %w", addr, err)
	}
	algos := []string{c.hostKey.Type()}
	if c.hostKey.Type() == ssh.KeyAlgoRSA {
		algos = []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256}
	}
	sshc, err := tunnel.SSHClient(ctx, conn, addr, &ssh.ClientConfig{
		User:              cfg.Cloud.User,
		Auth:              []ssh.AuthMethod{ssh.PublicKeys(c.o.SSHSigner)},
		HostKeyCallback:   tunnel.PinnedHostKey(c.hostKey),
		HostKeyAlgorithms: algos,
		Timeout:           20 * time.Second,
		ClientVersion:     "SSH-2.0-pac-node_" + version.Version,
	})
	if err != nil {
		return false, fmt.Errorf("ssh: %w", err)
	}
	defer sshc.Close()

	sctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	go func() {
		sshc.Wait()
		cancel(errors.New("ssh connection closed"))
	}()
	go c.keepalive(sctx, sshc, cancel)

	gc, err := grpc.NewClient("passthrough:///pac-node-channel",
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) {
			return sshc.DialContext(ctx, "tcp", cfg.Cloud.Channel)
		}),
	)
	if err != nil {
		return false, err
	}
	defer gc.Close()
	api := pb.NewNodeChannelClient(gc)
	stream, err := api.Control(sctx)
	if err != nil {
		return false, fmt.Errorf("control: %w", err)
	}

	// ---- 握手：Hello → Challenge → Proof → Grants → Ready
	hsTimer := time.AfterFunc(c.o.HandshakeTimeout, func() { cancel(errors.New("handshake timeout")) })
	g, gerr := c.o.Grants.Load()
	if gerr != nil {
		c.o.Logf("channel: grants unreadable, offering nothing: %v", gerr)
		g = &grants.Grants{}
	}
	if err := stream.Send(&pb.NodeMsg{Msg: &pb.NodeMsg_Hello{Hello: &pb.Hello{
		DeviceId: cfg.DeviceID, Version: version.Version, Protocol: version.Protocol,
		Caps: caps.OfferedOn(g, c.gateway), GrantsVersion: g.Version, Name: cfg.Name, Os: runtime.GOOS,
	}}}); err != nil {
		return false, c.cause(sctx, err)
	}
	m, err := stream.Recv()
	if err != nil {
		return false, c.cause(sctx, fmt.Errorf("waiting for challenge: %w", err))
	}
	ch := m.GetChallenge()
	if ch == nil {
		return false, fmt.Errorf("handshake: expected Challenge, got %T", m.Msg)
	}
	sig, err := SignProof(c.o.SigningKey, ch.Nonce, cfg.DeviceID)
	if err != nil {
		return false, err
	}
	if err := stream.Send(&pb.NodeMsg{Msg: &pb.NodeMsg_Proof{Proof: &pb.Proof{Signature: sig}}}); err != nil {
		return false, c.cause(sctx, err)
	}
	if err := stream.Send(&pb.NodeMsg{Msg: &pb.NodeMsg_Grants{Grants: &pb.Grants{Version: g.Version, Json: g.JSON()}}}); err != nil {
		return false, c.cause(sctx, err)
	}
	var rd *pb.Ready
	for rd == nil {
		m, err := stream.Recv()
		if err != nil {
			return false, c.cause(sctx, fmt.Errorf("waiting for ready: %w", err))
		}
		switch x := m.Msg.(type) {
		case *pb.CloudMsg_Ready:
			rd = x.Ready
		case *pb.CloudMsg_Heartbeat:
		default:
			return false, fmt.Errorf("handshake: expected Ready, got %T", m.Msg)
		}
	}
	hsTimer.Stop()

	hb := time.Duration(rd.HeartbeatSec) * time.Second
	if hb <= 0 {
		hb = time.Duration(cfg.HeartbeatSec) * time.Second
	}
	if hb <= 0 {
		hb = 15 * time.Second
	}
	sess := &session{api: api, sendCh: make(chan *pb.NodeMsg, 64), ctx: sctx, cancel: cancel, host: cfg.Cloud.Host}
	sess.lastRecv.Store(time.Now().UnixNano())
	c.mu.Lock()
	c.sess = sess
	c.cloudProtocol = rd.Protocol
	c.lastPending = ""
	c.lastGrants = g.JSON()
	queued := c.queued
	c.queued = nil
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		if c.sess == sess {
			c.sess = nil
			c.offlineSince = time.Now()
		}
		c.mu.Unlock()
	}()
	c.o.Logf("channel: ready (session %s, heartbeat %s)", rd.SessionId, hb)
	c.state("ready", nil)

	go func() {
		for {
			select {
			case m := <-sess.sendCh:
				if err := stream.Send(m); err != nil {
					cancel(fmt.Errorf("send: %w", err))
					return
				}
			case <-sctx.Done():
				return
			}
		}
	}()
	for _, e := range queued {
		sess.send(&pb.NodeMsg{Msg: &pb.NodeMsg_Event{Event: e}})
	}
	go c.heartbeatLoop(sess, hb)

	for {
		m, err := stream.Recv()
		if err != nil {
			cancel(err)
			break
		}
		sess.lastRecv.Store(time.Now().UnixNano())
		switch x := m.Msg.(type) {
		case *pb.CloudMsg_Invoke:
			c.handleInvoke(x.Invoke)
		case *pb.CloudMsg_Cancel:
			c.handleCancel(x.Cancel)
		case *pb.CloudMsg_OpenStream:
			c.handleOpenStream(x.OpenStream)
		case *pb.CloudMsg_GrantsRequest:
			go c.handleGrantsRequest(x.GrantsRequest)
		case *pb.CloudMsg_Heartbeat:
			sess.cloudHB.Store(true)
		}
	}
	return true, context.Cause(sctx)
}

func (c *Client) cause(ctx context.Context, err error) error {
	if cause := context.Cause(ctx); cause != nil && !errors.Is(cause, context.Canceled) {
		return cause
	}
	return err
}

// keepalive 每隔一段时间发一次 SSH 保活请求，连续 3 次没有回应就断开（1.10）。
func (c *Client) keepalive(ctx context.Context, sshc *ssh.Client, cancel context.CancelCauseFunc) {
	t := time.NewTicker(c.o.KeepaliveInterval)
	defer t.Stop()
	fails := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		done := make(chan error, 1)
		go func() {
			_, _, err := sshc.SendRequest("keepalive@openssh.com", true, nil)
			done <- err
		}()
		select {
		case err := <-done:
			if err == nil {
				fails = 0
				continue
			}
			fails++
		case <-time.After(c.o.KeepaliveInterval):
			fails++
		case <-ctx.Done():
			return
		}
		if fails >= 3 {
			cancel(errors.New("ssh keepalive: 3 missed"))
			sshc.Close()
			return
		}
	}
}

func (c *Client) refreshPath(s *session) {
	pctx, pcancel := context.WithTimeout(s.ctx, 2*time.Second)
	if p := c.o.Dialer.Path(pctx, s.host); p != "" {
		s.path.Store(p)
	}
	pcancel()
}

// heartbeatLoop 每 hb 发一次心跳。云电脑也回心跳时，连续 3 个周期收不到任何消息就断开重连。
func (c *Client) heartbeatLoop(s *session, hb time.Duration) {
	t := time.NewTicker(hb)
	defer t.Stop()
	c.refreshPath(s)
	var seq uint64
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-t.C:
		}
		if s.cloudHB.Load() && time.Since(time.Unix(0, s.lastRecv.Load())) > 3*hb {
			s.cancel(errors.New("heartbeat: 3 missed"))
			return
		}
		seq++
		c.refreshPath(s)
		path, _ := s.path.Load().(string)
		h := &pb.Heartbeat{Seq: seq, Cpu: cpuPercent(), UserActive: userActive(), Path: path}
		if g, err := c.o.Grants.Load(); err == nil && g.Allowed("gpu.status") {
			h.GpuMemUsed = gpuMemUsed(s.ctx)
		}
		s.send(&pb.NodeMsg{Msg: &pb.NodeMsg_Heartbeat{Heartbeat: h}})
	}
}

// ---------------------------------------------------------------- 调用

func (c *Client) sendResult(callID string, r *StoredResult) {
	s := c.current()
	if s == nil {
		return // 结果已缓存，云电脑重连后用同一个 callId 再问
	}
	s.send(&pb.NodeMsg{Msg: &pb.NodeMsg_Result{Result: &pb.Result{
		CallId: callID, Status: r.Status, ResultJson: r.ResultJSON,
		ErrorCode: r.ErrorCode, ErrorMessage: r.ErrorMessage, StreamIds: r.StreamIDs,
	}}})
}

func (c *Client) sendEvent(kind string, v any) {
	b, _ := json.Marshal(v)
	ev := &pb.DeviceEvent{Kind: kind, Json: string(b)}
	if s := c.current(); s != nil && s.send(&pb.NodeMsg{Msg: &pb.NodeMsg_Event{Event: ev}}) {
		return
	}
	c.mu.Lock()
	if len(c.queued) < 100 {
		c.queued = append(c.queued, ev)
	}
	c.mu.Unlock()
}

func (c *Client) handleInvoke(inv *pb.Invoke) {
	id := inv.CallId
	if id == "" {
		c.sendResult("", &StoredResult{Status: "error", ErrorCode: "bad_request", ErrorMessage: "call_id is required"})
		return
	}
	if e, ok := c.o.Results.Get(id); ok {
		if !e.Pending {
			go c.sendResult(e.CallID, e.Result)
			return
		}
		// 产物上次没传成功：云电脑会紧接着发一个新的 OpenStream，等它，然后重传（不重新执行）。
		c.startReupload(e, "")
		return
	}
	c.mu.Lock()
	if _, ok := c.inflight[id]; ok {
		c.mu.Unlock()
		return // 正在执行；完成时结果会发到当时的会话上
	}
	ctx, cancel := context.WithCancelCause(c.rootCtx)
	f := &inflight{cap: inv.Cap, cancel: cancel, since: time.Now(), leaseID: inv.LeaseId, leaseTTL: time.Duration(inv.LeaseTtlSec) * time.Second}
	if inv.Source != nil {
		f.bot = inv.Source.BotId
		f.src = grants.Source{ThreadID: inv.Source.ThreadId, BotID: inv.Source.BotId, Initiator: inv.Source.Initiator}
	}
	c.inflight[id] = f
	c.mu.Unlock()
	go c.runInvoke(ctx, cancel, inv)
}

func (c *Client) done(id string, cancel context.CancelCauseFunc) {
	cancel(nil)
	c.mu.Lock()
	delete(c.inflight, id)
	delete(c.preStreams, id)
	c.mu.Unlock()
}

func (c *Client) runInvoke(ctx context.Context, cancel context.CancelCauseFunc, inv *pb.Invoke) {
	defer c.done(inv.CallId, cancel)
	if inv.DeadlineUnixMs > 0 {
		var dc context.CancelFunc
		ctx, dc = context.WithDeadline(ctx, time.UnixMilli(inv.DeadlineUnixMs))
		defer dc()
	}
	src := grants.Source{}
	if inv.Source != nil {
		src = grants.Source{ThreadID: inv.Source.ThreadId, BotID: inv.Source.BotId, Initiator: inv.Source.Initiator}
	}
	res := c.execute(ctx, inv, src)
	if inv.Cap == "forward.open" && res.Status == "ok" {
		c.addForward(inv, res)
	}
	rec := grants.UsageRecord{Cap: inv.Cap, CallID: inv.CallId, Status: res.Status, ErrorCode: res.ErrorCode}
	if src != (grants.Source{}) {
		rec.Source = &src
	}
	if err := c.o.Usage.Append(rec); err != nil {
		c.o.Logf("usage log: %v", err)
	}
	c.sendResult(inv.CallId, res)
}

// 这些错误码不缓存：云电脑用同一个 callId 再调用时重新执行（对应的操作是安全可重试的）。
var uncached = map[string]bool{"stream_failed": true, "interrupted": true}

func (c *Client) execute(ctx context.Context, inv *pb.Invoke, src grants.Source) *StoredResult {
	store := func(r *StoredResult) *StoredResult {
		if !uncached[r.ErrorCode] {
			if err := c.o.Results.Put(&Entry{CallID: inv.CallId, Cap: inv.Cap, Result: r}); err != nil {
				c.o.Logf("result cache: %v", err)
			}
		}
		return r
	}
	g, err := c.o.Grants.Load()
	if err != nil {
		return store(&StoredResult{Status: "denied", ErrorCode: "grants_unreadable", ErrorMessage: err.Error()})
	}
	h, ok := caps.Get(inv.Cap)
	if !ok {
		return store(&StoredResult{Status: "error", ErrorCode: "unknown_cap", ErrorMessage: "unknown capability " + inv.Cap})
	}
	if !h.Supported() {
		return store(&StoredResult{Status: "error", ErrorCode: "unsupported", ErrorMessage: inv.Cap + " is not supported on this device"})
	}
	// 本机说了算：不管云电脑怎么想，每次都按本机授权再查一遍。
	if err := g.Check(inv.Cap, src.BotID); err != nil {
		return store(&StoredResult{Status: "denied", ErrorCode: "denied", ErrorMessage: err.Error()})
	}
	// 仅中继模式的额外规则（2.13）。
	if err := g.CheckRoute(inv.Cap, c.gateway); err != nil {
		return store(&StoredResult{Status: "denied", ErrorCode: "privacy_gateway", ErrorMessage: err.Error()})
	}
	call := &caps.Call{
		ID: inv.CallId, Cap: inv.Cap, Args: json.RawMessage(inv.ArgsJson), Source: src,
		Grants: g, StateDir: c.o.Config.StateDir, Streams: c,
		StreamID: func(ctx context.Context, suffix string) string { return c.waitStream(ctx, inv.CallId, suffix) },
	}
	if len(call.Args) == 0 {
		call.Args = json.RawMessage("{}")
	}
	out, err := h.Run(ctx, call)
	if err != nil {
		return store(c.errorResult(ctx, err))
	}
	if out.Output != nil {
		e := &Entry{CallID: inv.CallId, Cap: inv.Cap, Output: out.Output, StreamID: c.waitStream(ctx, inv.CallId, "out"), Partial: out.Result, Pending: true}
		// 先记下产物再上传：上传失败时不会重新执行（不会重拍）。
		if err := c.o.Results.Put(e); err != nil {
			c.o.Logf("result cache: %v", err)
		}
		r, err := c.uploadOutput(ctx, e)
		if err != nil {
			if ctx.Err() != nil {
				return store(c.errorResult(ctx, ctx.Err()))
			}
			return &StoredResult{Status: "error", ErrorCode: "stream_failed", ErrorMessage: err.Error()}
		}
		return r
	}
	b, err := json.Marshal(out.Result)
	if err != nil {
		return store(&StoredResult{Status: "error", ErrorCode: "internal", ErrorMessage: err.Error()})
	}
	return store(&StoredResult{Status: "ok", ResultJSON: string(b)})
}

func (c *Client) errorResult(ctx context.Context, err error) *StoredResult {
	if ctx.Err() != nil {
		cause := context.Cause(ctx)
		switch {
		case errors.Is(cause, errCancelled):
			return &StoredResult{Status: "cancelled", ErrorCode: "cancelled", ErrorMessage: "cancelled by cloud"}
		case errors.Is(cause, errRevoked):
			return &StoredResult{Status: "cancelled", ErrorCode: "revoked", ErrorMessage: "grant revoked on this device"}
		case errors.Is(cause, errUserStopped):
			return &StoredResult{Status: "denied", ErrorCode: "user_stopped", ErrorMessage: "stopped by the user on this device"}
		case errors.Is(cause, errLeaseExpired):
			return &StoredResult{Status: "cancelled", ErrorCode: "lease_expired", ErrorMessage: "lease expired while the device was disconnected"}
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			return &StoredResult{Status: "error", ErrorCode: "deadline_exceeded", ErrorMessage: "deadline exceeded"}
		default:
			return &StoredResult{Status: "error", ErrorCode: "interrupted", ErrorMessage: "pac-node is shutting down"}
		}
	}
	e := caps.AsError(err, "internal")
	if e.Denied {
		return &StoredResult{Status: "denied", ErrorCode: e.Code, ErrorMessage: e.Message}
	}
	return &StoredResult{Status: "error", ErrorCode: e.Code, ErrorMessage: e.Message}
}

// uploadOutput 把产物经文件流传给云电脑，补全结果并写入缓存。
func (c *Client) uploadOutput(ctx context.Context, e *Entry) (*StoredResult, error) {
	f, err := os.Open(e.Output.Path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if e.Output.Offset > 0 {
		if _, err := f.Seek(e.Output.Offset, io.SeekStart); err != nil {
			return nil, err
		}
	}
	n, sum, err := c.Upload(ctx, e.StreamID, f)
	if err != nil {
		return nil, err
	}
	m := map[string]any{}
	if e.Partial != nil {
		b, _ := json.Marshal(e.Partial)
		if json.Unmarshal(b, &m) != nil {
			m = map[string]any{"value": e.Partial}
		}
	}
	m["stream_id"], m["size"], m["sha256"] = e.StreamID, n, sum
	if e.Output.Name != "" {
		m["name"] = e.Output.Name
	}
	if e.Output.MIME != "" {
		m["mime"] = e.Output.MIME
	}
	b, _ := json.Marshal(m)
	r := &StoredResult{Status: "ok", ResultJSON: string(b), StreamIDs: []string{e.StreamID}}
	e.Result, e.Pending = r, false
	if err := c.o.Results.Put(e); err != nil {
		c.o.Logf("result cache: %v", err)
	}
	return r, nil
}

// startReupload 把一个已执行过的调用的产物再传一次（不重新执行），然后回 Result。
// streamID 为空时等云电脑的 OpenStream（它紧跟在重发的 Invoke 后面）。
// 在读控制流的 goroutine 里同步登记，保证随后到的 OpenStream 能交给它。
func (c *Client) startReupload(e *Entry, streamID string) {
	c.mu.Lock()
	if _, ok := c.inflight[e.CallID]; ok {
		if streamID != "" {
			c.putStreamLocked(e.CallID, streamID)
		}
		c.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancelCause(c.rootCtx)
	c.inflight[e.CallID] = &inflight{cap: e.Cap, cancel: cancel}
	c.mu.Unlock()
	go func() {
		defer c.done(e.CallID, cancel)
		if r := c.recheckOutput(e); r != nil {
			c.o.Results.Put(&Entry{CallID: e.CallID, Cap: e.Cap, Result: r})
			c.sendResult(e.CallID, r)
			return
		}
		if streamID == "" {
			e.StreamID = c.waitStreamDefault(ctx, e.CallID, e.StreamID)
		} else {
			e.StreamID = streamID
		}
		r, err := c.uploadOutput(ctx, e)
		if err != nil {
			r = &StoredResult{Status: "error", ErrorCode: "stream_failed", ErrorMessage: err.Error()}
			if ctx.Err() != nil {
				r = c.errorResult(ctx, ctx.Err())
			}
		}
		c.sendResult(e.CallID, r)
	}()
}

// recheckOutput 在重新上传一个不是自己临时文件的产物前，再查一遍授权。不通过时返回 denied 结果。
func (c *Client) recheckOutput(e *Entry) *StoredResult {
	if e.Output.Temp {
		return nil
	}
	g, err := c.o.Grants.Load()
	if err == nil {
		err = g.Check(e.Cap, "")
	}
	if err == nil {
		_, err = g.ResolvePath(e.Output.Path, false)
	}
	if err != nil {
		return &StoredResult{Status: "denied", ErrorCode: "denied", ErrorMessage: err.Error()}
	}
	return nil
}

func (c *Client) handleCancel(m *pb.Cancel) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if f, ok := c.inflight[m.CallId]; ok {
		f.cancel(errCancelled)
	}
	if fw, ok := c.forwards[m.CallId]; ok {
		c.closeForwardLocked(fw)
	}
}

// handleOpenStream：云电脑在控制流上给出一条数据流的 stream_id（紧跟在 Invoke 后面，也可能在前面）。
//   - 调用正在执行或还没开始：记下来，这次调用的产物上传（或 file.write 的下载）就用这条流。
//   - 调用已完成且有产物（云电脑没收全）：把产物传到这条新流上，再回一次 Result，报新的 stream_id。
func (c *Client) handleOpenStream(m *pb.OpenStream) {
	if m.Kind == "forward" {
		go c.serveForward(m)
		return
	}
	if m.Kind != "" && m.Kind != "file" && m.Kind != "terminal" {
		c.sendEvent("stream-error", map[string]string{"call_id": m.CallId, "stream_id": m.StreamId, "error": "unsupported stream kind " + m.Kind})
		return
	}
	c.mu.Lock()
	_, running := c.inflight[m.CallId]
	if running {
		c.putStreamLocked(m.CallId, m.StreamId)
		c.mu.Unlock()
		return
	}
	c.mu.Unlock()
	if e, ok := c.o.Results.Get(m.CallId); ok && e.Output != nil {
		c.startReupload(e, m.StreamId)
		return
	}
	c.mu.Lock()
	c.putStreamLocked(m.CallId, m.StreamId)
	c.mu.Unlock()
}

func (c *Client) putStreamLocked(callID, streamID string) {
	for id, p := range c.preStreams {
		if time.Since(p.at) > 10*time.Minute {
			delete(c.preStreams, id)
		}
	}
	c.preStreams[callID] = preStream{id: streamID, at: time.Now()}
	if ch, ok := c.streamWaiters[callID]; ok {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// StreamWait 是等云电脑 OpenStream 的最长时间，超时后用设备自己生成的 ID（call_id + "." + 后缀）。
var StreamWait = 10 * time.Second

// waitStream 返回调用要用的流 ID：等云电脑的 OpenStream 给出；等不到时用 call_id + "." + suffix。
func (c *Client) waitStream(ctx context.Context, callID, suffix string) string {
	return c.waitStreamDefault(ctx, callID, callID+"."+suffix)
}

func (c *Client) waitStreamDefault(ctx context.Context, callID, def string) string {
	ch := make(chan struct{}, 1)
	c.mu.Lock()
	c.streamWaiters[callID] = ch
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.streamWaiters, callID)
		c.mu.Unlock()
	}()
	t := time.NewTimer(StreamWait)
	defer t.Stop()
	for {
		c.mu.Lock()
		if p, ok := c.preStreams[callID]; ok {
			delete(c.preStreams, callID)
			c.mu.Unlock()
			return p.id
		}
		c.mu.Unlock()
		select {
		case <-ch:
		case <-t.C:
			c.o.Logf("channel: no OpenStream for %s within %s, using %s", callID, StreamWait, def)
			return def
		case <-ctx.Done():
			return def
		}
	}
}

// ---------------------------------------------------------------- 数据流

type ackTimeoutStream struct {
	ChunkStream
	cancel  context.CancelFunc
	timeout time.Duration
}

func (s *ackTimeoutStream) CloseSend() error {
	time.AfterFunc(s.timeout, s.cancel)
	return s.ChunkStream.CloseSend()
}

func (c *Client) openData(ctx context.Context) (pb.NodeChannel_DataClient, context.CancelFunc, error) {
	s := c.current()
	if s == nil {
		return nil, nil, errors.New("device channel is not connected")
	}
	dctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(s.ctx, cancel)
	st, err := s.api.Data(dctx)
	if err != nil {
		stop()
		cancel()
		return nil, nil, err
	}
	return st, func() { stop(); cancel() }, nil
}

// Upload 打开一条设备 → 云电脑的数据流，把 r 传过去。
func (c *Client) Upload(ctx context.Context, streamID string, r io.Reader) (int64, string, error) {
	st, done, err := c.openData(ctx)
	if err != nil {
		return 0, "", err
	}
	defer done()
	dctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(dctx, done)
	defer stop()
	return SendStream(&ackTimeoutStream{ChunkStream: st, cancel: cancel, timeout: c.o.AckTimeout}, streamID, r)
}

// Download 打开一条云电脑 → 设备的数据流，内容写进 w（caps.Streams）。
func (c *Client) Download(ctx context.Context, streamID string, w io.Writer) (int64, string, error) {
	st, done, err := c.openData(ctx)
	if err != nil {
		return 0, "", err
	}
	defer done()
	return ReceiveStream(st, streamID, w)
}

// ---------------------------------------------------------------- 授权变化

// onGrantsChanged：本机授权文件变了。把新授权发给云电脑（Grants + DeviceEvent grants-changed），
// 并取消不再被允许的进行中调用（2.14「你撤销授权」）。
func (c *Client) onGrantsChanged(g *grants.Grants) {
	j := g.JSON()
	c.mu.Lock()
	same := j == c.lastGrants
	c.lastGrants = j
	c.mu.Unlock()
	if same {
		return
	}
	c.o.Logf("channel: grants changed (version %d)", g.Version)
	if s := c.current(); s != nil {
		s.send(&pb.NodeMsg{Msg: &pb.NodeMsg_Grants{Grants: &pb.Grants{Version: g.Version, Json: g.JSON()}}})
	}
	c.sendEvent("grants-changed", map[string]any{"version": g.Version, "caps": caps.OfferedOn(g, c.gateway), "paused": g.Paused})
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, f := range c.inflight {
		if g.Check(f.cap, f.bot) != nil || g.CheckRoute(f.cap, c.gateway) != nil {
			f.cancel(errRevoked)
		}
	}
	for _, fw := range c.forwards {
		if !g.AllowPort(fw.port) || g.Check("forward.open", fw.bot) != nil {
			c.closeForwardLocked(fw)
		}
	}
}

// leaseWatch：断线超过租约期限时，停止持有租约的调用（2.6「租约」：设备本机同时停止采集）。
func (c *Client) leaseWatch(ctx context.Context) {
	t := time.NewTicker(250 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		c.syncPending()
		c.mu.Lock()
		if c.sess == nil {
			off := time.Since(c.offlineSince)
			for _, f := range c.inflight {
				if f.leaseID != "" && f.leaseTTL > 0 && off > f.leaseTTL {
					f.cancel(errLeaseExpired)
				}
			}
		}
		c.mu.Unlock()
	}
}

// syncPending 在待确认列表变化时（包括别的进程用 CLI 确认了），把整份列表发给云电脑（DeviceEvent grants-pending）。
func (c *Client) syncPending() {
	list := c.o.Pending.List()
	if list == nil {
		list = []grants.Pending{}
	}
	b, _ := json.Marshal(list)
	c.mu.Lock()
	changed := string(b) != c.lastPending && c.sess != nil
	if changed {
		c.lastPending = string(b)
	}
	c.mu.Unlock()
	if changed {
		c.sendEvent("grants-pending", map[string]any{"pending": list})
	}
}

// ---------------------------------------------------------------- 授权修改请求

// handleGrantsRequest：云电脑转来的授权修改（2.8 第 2 条）。收窄的立即生效，放宽的等本机确认。
func (c *Client) handleGrantsRequest(m *pb.GrantsRequest) {
	var ops []grants.Op
	out := grants.RequestOutcome{RequestID: m.RequestId}
	if err := json.Unmarshal([]byte(m.OpsJson), &ops); err != nil || len(ops) == 0 {
		out.Status, out.Error = "rejected", "ops_json must be a non-empty array of ops"
	} else {
		out = grants.HandleRequest(c.o.Grants, c.o.Pending, m.RequestId, m.RequestedBy, m.Reason, ops)
	}
	c.o.Logf("channel: grants request %s from %q: %s %v %v", m.RequestId, m.RequestedBy, out.Status, out.Applied, out.Waiting)
	if out.Version > 0 {
		// 授权文件已经改了：马上推一次，不等文件监视（「立即生效」）。
		if g, err := c.o.Grants.Load(); err == nil {
			c.onGrantsChanged(g)
		}
	}
	c.sendEvent("grants-request", out)
	if out.PendingID != "" && c.o.OnPending != nil {
		for _, p := range c.o.Pending.List() {
			if p.ID == out.PendingID {
				c.o.OnPending(p)
			}
		}
	}
}

// ConfirmPending 在本机确认一条放宽请求，并告诉云电脑。
func (c *Client) ConfirmPending(id string) (*grants.Grants, error) {
	g, p, err := grants.Confirm(c.o.Grants, c.o.Pending, id)
	if err != nil {
		return nil, err
	}
	c.onGrantsChanged(g)
	c.sendEvent("grants-request", grants.RequestOutcome{RequestID: p.RequestID, PendingID: p.ID, Status: "confirmed", Version: g.Version})
	return g, nil
}

// RejectPending 在本机拒绝一条放宽请求。
func (c *Client) RejectPending(id string) error {
	p, ok, err := c.o.Pending.Take(id)
	if err != nil {
		return err
	}
	if !ok {
		return fmt.Errorf("no pending request %q", id)
	}
	c.sendEvent("grants-request", grants.RequestOutcome{RequestID: p.RequestID, PendingID: p.ID, Status: "declined"})
	return nil
}

// StopAll 是本机的「停止」按钮：结束所有进行中的调用和转发（以「被拒绝 / user_stopped」结束）。
func (c *Client) StopAll() int {
	c.mu.Lock()
	n := 0
	for _, f := range c.inflight {
		f.cancel(errUserStopped)
		n++
	}
	for _, fw := range c.forwards {
		c.closeForwardLocked(fw)
		n++
	}
	c.mu.Unlock()
	c.sendEvent("user-stop", map[string]any{"stopped": n})
	return n
}
