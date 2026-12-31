// Package direct 是设备间直连（pac-node/docs/screen-protocol-v2.md 第 6 节）的被控端：
// 在私网的 TCP 3780 上等本账户另一台设备的 PAC App 连进来，验过云电脑签的票据后，
// 在本机起 `pac-node screen share --protocol 2 …`，把连接和它的标准输入输出接起来。画面不经过云电脑。
//
// 放行要同时满足：对端是本账户用户的设备（私网 WhoIs，不是 tag: 节点）；对端的私网 IP 等于票据里的
// controllerIp；票据由 ssh.json 里同名云电脑的公钥签名、给的是这台设备、没过期、nonce 没用过；
// 「允许云电脑控制这台设备」开着（ssh.json 的 enabled，和 SSH 同一个开关）。
// 之后的确认框、信任和活动记录都由 screen share 子进程照经 SSH 进来时一样处理。
package direct

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

// Port 是私网上监听的端口。
const Port = 3780

// EnvPort 加在 SSH 子进程的环境里：这台设备在私网上开着直连（screen info 据此报 share.direct）。
const EnvPort = "PAC_NODE_DIRECT_PORT"

// EnvInitialFrameAck lets an older screen subprocess ignore the optional hello hint.
const EnvInitialFrameAck = "PAC_SCREEN_INITIAL_FRAME_ACK"

// EnvVolcRTC signals a capable direct viewer. The host still has to opt in.
const EnvVolcRTC = "PAC_SCREEN_VOLC_VIEWER"
const VolcInputCapable = "input-v1"

// EnvRTCPipe identifies inherited local handles and their protocol, never a grant.
const EnvRTCPipe = "PAC_NODE_SCREEN_RTC_PIPE"
const MaxRTCResponse = 32 << 10

type RTCIssuer = func(context.Context) ([]byte, error)

var ErrScreenRTCRevoked = tunnel.ErrScreenRTCRevoked

// Via 是活动记录里这条路的名字。
const Via = "direct"

const (
	defaultHelloTimeout = 10 * time.Second
	defaultMaxSessions  = 4
	// maxHandshakes 是同时在握手的连接数上限；多出来的直接断开。
	maxHandshakes = 16
	// stopGrace 是控制端断开（子进程的标准输入读到结尾）后等子进程自己收场多久，之后先 SIGTERM 再杀。
	stopGrace   = 5 * time.Second
	reloadEvery = 2 * time.Second
	// drainGrace 是子进程退出后，等它剩下的输出送到控制端最多多久。
	drainGrace = 2 * time.Second
	// refusalEvery 是同一个来源、同一种拒绝在活动记录里最多多久记一行。
	refusalEvery = time.Minute
)

// Server 是直连的监听。Listen、Classify 由调用方给（tsnet 节点，或测试里的替身）。
type Server struct {
	Listen   func() (net.Listener, error)
	Classify func(ctx context.Context, remote string) tunnel.Peer
	// SSHFile 是 ssh.json：开关和放行的云电脑（它们的公钥用来验票据）。每条连接都重读。
	SSHFile string
	// DeviceID 是这台设备在账户里的 ID（tnd_…），票据的 target 要等于它。取不到（空）时一律拒绝。
	DeviceID func() string
	// ScreenRTC exchanges an already verified direct ticket. Only the local
	// screen subprocess can request it, after verifying the controller proof.
	ScreenRTC func(controllerIP, ticket string, renewable bool) RTCIssuer
	// Program 是 pac-node 自己的路径。
	Program string
	// Env 是经 SSH 进来的命令也有的那几项（sshd.Server.Env：PAC_NODE_BIN、PAC_NODE_SCREEN_FILE…）。
	Env  []string
	Log  *sshd.ActivityLog
	Logf func(string, ...any)

	// 以下只有测试改。
	Now          func() time.Time
	Command      func(ctx context.Context, program string, args, env []string) *exec.Cmd
	HelloTimeout time.Duration
	MaxSessions  int

	nonces Nonces

	mu         sync.Mutex
	ln         net.Listener
	listenErr  string
	handshakes int
	sessions   map[string]*session
	// refusals 是每个「来源 IP + 原因」上一次记进活动记录的时间和之后没记的次数。
	refusals map[string]*refusalCount
}

type refusalCount struct {
	at      time.Time
	skipped int
}

type session struct {
	id     string
	cloud  string
	key    []byte
	cancel context.CancelFunc
	conn   net.Conn
}

func (s *Server) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Server) logf(format string, args ...any) {
	if s.Logf != nil {
		s.Logf(format, args...)
	}
}

// Active 是正在进行的直连会话数（自动更新据此判断是不是空闲）。
func (s *Server) Active() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.sessions)
}

// Listening 说明监听开着没有。
func (s *Server) Listening() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ln != nil
}

// Run 保证监听开着（私网还没就绪时每两秒重试），每两秒按 ssh.json 收掉不再被放行的会话，直到 ctx 结束。
func (s *Server) Run(ctx context.Context) {
	t := time.NewTicker(reloadEvery)
	defer t.Stop()
	for {
		s.listen(ctx)
		s.enforce()
		select {
		case <-ctx.Done():
			s.mu.Lock()
			if s.ln != nil {
				s.ln.Close()
			}
			for _, a := range s.sessions {
				a.cancel()
				a.conn.Close()
			}
			s.mu.Unlock()
			return
		case <-t.C:
		}
	}
}

func (s *Server) listen(ctx context.Context) {
	s.mu.Lock()
	open := s.ln != nil
	s.mu.Unlock()
	if open || ctx.Err() != nil {
		return
	}
	ln, err := s.Listen()
	s.mu.Lock()
	if err != nil {
		if msg := err.Error(); msg != s.listenErr {
			s.listenErr = msg
			s.logf("direct: listen: %v", err)
		}
		s.mu.Unlock()
		return
	}
	s.ln, s.listenErr = ln, ""
	s.mu.Unlock()
	s.logf("direct: listening on %s", ln.Addr())
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				ln.Close()
				s.mu.Lock()
				if s.ln == ln {
					s.ln = nil
				}
				s.mu.Unlock()
				return
			}
			go s.Handle(ctx, c)
		}
	}()
}

// enforce 在开关关掉、或者签票据的云电脑不再被放行时结束它的会话，和 SSH 一样。
func (s *Server) enforce() {
	s.mu.Lock()
	n := len(s.sessions)
	s.mu.Unlock()
	if n == 0 {
		return
	}
	cfg, err := sshd.LoadConfig(s.SSHFile)
	if err != nil {
		// 写坏的文件保持现状，和 sshd 一样。
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, a := range s.sessions {
		if !cfg.Enabled || !keyStillAllowed(cfg, a.cloud, a.key) {
			s.logf("direct: %s is no longer allowed; ending session %s", a.cloud, a.id)
			a.cancel()
			a.conn.Close()
		}
	}
}

func keyStillAllowed(cfg sshd.Config, cloud string, key []byte) bool {
	for _, k := range CloudKeys(cfg, cloud) {
		if string(k.Marshal()) == string(key) {
			return true
		}
	}
	return false
}

func newID() string {
	var b [4]byte
	rand.Read(b[:])
	return "d" + hex.EncodeToString(b[:])
}

// Handle 处理一条连进来的连接，直到会话结束。
func (s *Server) Handle(ctx context.Context, nc net.Conn) {
	defer nc.Close()
	remote := nc.RemoteAddr().String()
	s.mu.Lock()
	if s.handshakes >= maxHandshakes {
		s.mu.Unlock()
		s.refused(nc, remote, remote, refuse("busy", "too many direct connections; try again shortly"), false)
		return
	}
	s.handshakes++
	s.mu.Unlock()
	t, hello, peerName, err := s.handshake(ctx, nc, remote)
	s.mu.Lock()
	s.handshakes--
	s.mu.Unlock()
	if err != nil {
		s.refused(nc, peerName, remote, err, true)
		return
	}
	s.serve(ctx, nc, remote, t, hello)
}

// handshake 读 direct_hello 并逐项检查。回的 peerName 用于记录。
func (s *Server) handshake(ctx context.Context, nc net.Conn, remote string) (*Ticket, *Hello, string, error) {
	peerName := remote
	peerIP := addrIP(remote)
	if s.Classify == nil {
		return nil, nil, peerName, refuse("not_account_device", "only this account's devices may connect")
	}
	peer := s.Classify(ctx, remote)
	if peer.Name != "" {
		peerName = peer.Name
	}
	if peer.Kind != tunnel.PeerMine {
		return nil, nil, peerName, refuse("not_account_device", "only this account's devices may connect")
	}
	timeout := s.HelloTimeout
	if timeout <= 0 {
		timeout = defaultHelloTimeout
	}
	nc.SetReadDeadline(time.Now().Add(timeout))
	payload, err := ReadControl(nc)
	nc.SetReadDeadline(time.Time{})
	switch {
	case errors.Is(err, ErrFrameTooLarge):
		return nil, nil, peerName, refuse("frame_too_large", err.Error())
	case errors.Is(err, ErrFrameType), errors.Is(err, ErrNotObject):
		return nil, nil, peerName, refuse("bad_hello", err.Error())
	case err != nil:
		return nil, nil, peerName, refuse("no_hello", "no direct_hello received")
	}
	hello, err := ParseHello(payload)
	if err != nil {
		return nil, nil, peerName, err
	}
	cfg, err := sshd.LoadConfig(s.SSHFile)
	if err != nil {
		return nil, nil, peerName, refuse("disabled", "the remote-control settings of this device cannot be read")
	}
	t, err := ParseTicket(hello.Ticket, func(cloud string) []ssh.PublicKey { return CloudKeys(cfg, cloud) })
	if err != nil {
		return nil, nil, peerName, err
	}
	peerName = fmt.Sprintf("%s · 直连 %s", t.Cloud, peerIP)
	target := ""
	if s.DeviceID != nil {
		target = s.DeviceID()
	}
	now := s.now()
	if err := t.Check(Expect{Target: target, Peer: peerIP, Now: now}); err != nil {
		return nil, nil, peerName, err
	}
	// 签名和有效期都对了才用掉 nonce：伪造的票据不能把别人的 nonce 占掉。
	if err := s.nonces.Use(t.Nonce, time.Unix(t.Exp, 0), now); err != nil {
		return nil, nil, peerName, err
	}
	if !cfg.Enabled {
		return nil, nil, peerName, refuse("disabled", "cloud computers may not control this device (turned off on the device)")
	}
	return t, hello, peerName, nil
}

func addrIP(remote string) netip.Addr {
	if ap, err := netip.ParseAddrPort(remote); err == nil {
		return ap.Addr().Unmap()
	}
	if a, err := netip.ParseAddr(remote); err == nil {
		return a.Unmap()
	}
	return netip.Addr{}
}

// refused 记一条拒绝；tell 为真时先回一个 error 控制帧。
func (s *Server) refused(nc net.Conn, peer, remote string, err error, tell bool) {
	code, msg := "failed", err.Error()
	var r *Refusal
	if errors.As(err, &r) {
		code, msg = r.Code, r.Msg
	}
	if tell {
		nc.SetWriteDeadline(time.Now().Add(5 * time.Second))
		WriteControl(nc, map[string]string{"type": "error", "code": code, "message": msg})
	}
	skipped, ok := s.shouldRecord(addrIP(remote).String()+"|"+code, s.now())
	if !ok {
		return
	}
	reason := code + ": " + msg
	if skipped > 0 {
		reason += fmt.Sprintf(" (and %d more like this in the last minute)", skipped)
	}
	s.logf("direct: refused %s (%s): %s", remote, peer, reason)
	s.Log.Write(sshd.Event{Event: "refused", Peer: peer, Remote: remote, Via: Via, Reason: reason})
}

// shouldRecord 限速拒绝的记录：同一个来源、同一种原因每分钟只记一行，下一行带上中间没记的次数。
// 同账户里一台出了问题的设备反复连，不至于把真正的会话记录从 1 MB 的活动记录里挤出去。
func (s *Server) shouldRecord(key string, now time.Time) (skipped int, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.refusals == nil {
		s.refusals = map[string]*refusalCount{}
	}
	if len(s.refusals) > 1000 {
		for k, c := range s.refusals {
			if now.Sub(c.at) >= refusalEvery {
				delete(s.refusals, k)
			}
		}
	}
	c := s.refusals[key]
	if c != nil && now.Sub(c.at) < refusalEvery && !now.Before(c.at) {
		c.skipped++
		return 0, false
	}
	if c == nil {
		c = &refusalCount{}
		s.refusals[key] = c
	}
	skipped, c.at, c.skipped = c.skipped, now, 0
	return skipped, true
}

// childEnv 是子进程的环境：本进程的环境去掉会话相关的几项，加上和经 SSH 进来时一样的几项。
// 放在最后的几项以这里为准（exec 取同名变量的最后一个）。
func (s *Server) childEnv(t *Ticket, id, peer string, hello *Hello) []string {
	drop := map[string]bool{
		EnvInitialFrameAck: true,
		EnvVolcRTC:         true,
		EnvRTCPipe:         true,
		sshd.EnvPeer:       true, sshd.EnvSession: true, sshd.EnvPeerFingerprint: true, sshd.EnvWindowsShare: true,
		"PAC_SCREEN_CONTROLLER_KEY": true, "PAC_NODE_SCREEN_TARGET": true,
		"SSH_CONNECTION": true, "SSH_CLIENT": true, "SSH_TTY": true,
	}
	var env []string
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if !drop[strings.ToUpper(k)] {
			env = append(env, kv)
		}
	}
	for _, kv := range s.Env {
		key, _, _ := strings.Cut(kv, "=")
		switch strings.ToUpper(key) {
		case EnvInitialFrameAck, EnvVolcRTC, EnvRTCPipe:
			continue
		default:
			env = append(env, kv)
		}
	}
	if hello.FrameAck {
		env = append(env, EnvInitialFrameAck+"=1")
	}
	if runtime.GOOS == "windows" {
		// 和经 SSH 进来时一样，只有节点自己验过身份才加。子进程还会按 node.json、ssh.json、
		// screen.json 重新核对设备开关和这把公钥，之后每一帧、每次输入前都再核对。
		env = append(env, sshd.EnvWindowsShare+"=1")
	}
	if hello.rtcViewer() {
		version := "1"
		if hello.VolcInput {
			version = VolcInputCapable
		}
		env = append(env, EnvVolcRTC+"="+version)
	}
	return append(env,
		sshd.EnvPeer+"="+peer,
		sshd.EnvSession+"="+id,
		sshd.EnvPeerFingerprint+"="+ssh.FingerprintSHA256(t.Key),
		"PAC_SCREEN_CONTROLLER_KEY="+t.ControllerKey,
		"PAC_NODE_SCREEN_TARGET="+t.Target,
	)
}

func (hello *Hello) rtcViewer() bool {
	return hello.VolcRTC && hello.Quality == "high" && (hello.Codec == "" || hello.Codec == "h264") && hello.Window == ""
}

func (s *Server) command(ctx context.Context, args, env []string) *exec.Cmd {
	if s.Command != nil {
		return s.Command(ctx, s.Program, args, env)
	}
	cmd := exec.CommandContext(ctx, s.Program, args...)
	cmd.Env = env
	return cmd
}

// terminate 先让子进程自己收场（它会松开按下的键和鼠标键）。Windows 上没有 SIGTERM，
// 关掉它的标准输入，和控制端断开一样。到 WaitDelay 还没退出就强行结束。
func terminate(p *os.Process, stdin io.Closer) error {
	if runtime.GOOS == "windows" && stdin != nil {
		return stdin.Close()
	}
	if err := p.Signal(syscall.SIGTERM); err != nil {
		return p.Kill()
	}
	return nil
}

func (s *Server) serve(ctx context.Context, nc net.Conn, remote string, t *Ticket, hello *Hello) {
	peer := fmt.Sprintf("%s · 直连 %s", t.Cloud, addrIP(remote))
	id := newID()
	max := s.MaxSessions
	if max <= 0 {
		max = defaultMaxSessions
	}
	sctx, cancel := context.WithCancel(ctx)
	defer cancel()
	s.mu.Lock()
	if len(s.sessions) >= max {
		s.mu.Unlock()
		s.refused(nc, peer, remote, refuse("busy", "too many direct sessions on this device"), true)
		return
	}
	if s.sessions == nil {
		s.sessions = map[string]*session{}
	}
	s.sessions[id] = &session{id: id, cloud: t.Cloud, key: t.Key.Marshal(), cancel: cancel, conn: nc}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.sessions, id)
		s.mu.Unlock()
	}()

	args := shareArgs(t.Mode, hello)
	command := strings.Join(args, " ")
	cmd := s.command(sctx, args, s.childEnv(t, id, peer, hello))
	// Stop issuing grants as soon as the controller disconnects. The child may
	// still need its short grace period to release any held keys.
	grantCtx, stopGrants := context.WithCancel(sctx)
	defer stopGrants()
	cmd.WaitDelay = 3 * time.Second
	// 标准输出用自己的管道：这样 Wait 不用等输出读完，子进程一退出就能收场（见下面的 drainGrace）。
	stdin, err := cmd.StdinPipe()
	cmd.Cancel = func() error { return terminate(cmd.Process, stdin) }
	var stdout, stdoutW *os.File
	if err == nil {
		stdout, stdoutW, err = os.Pipe()
	}
	if err == nil {
		cmd.Stdout = stdoutW
		var issue RTCIssuer
		if s.ScreenRTC != nil && hello.Protocol == 2 && hello.rtcViewer() && t.ControllerKey != "" {
			exchange := s.ScreenRTC(t.ControllerIP, hello.Ticket, hello.VolcRenew)
			issue = func(ctx context.Context) ([]byte, error) {
				cfg, err := sshd.LoadConfig(s.SSHFile)
				if err != nil || !cfg.Enabled || !keyStillAllowed(cfg, t.Cloud, t.Key.Marshal()) || s.DeviceID() != t.Target {
					return nil, ErrScreenRTCRevoked
				}
				return exchange(ctx)
			}
		}
		err = StartScreenCommand(grantCtx, cmd, issue, hello.VolcRenew)
		stdoutW.Close()
		if err != nil {
			stdout.Close()
		}
	}
	if err != nil {
		s.refused(nc, peer, remote, refuse("failed", "the screen session could not start"), true)
		s.logf("direct: start: %v", err)
		return
	}
	s.logf("direct: session %s from %s (%s): %s", id, remote, peer, command)
	s.Log.Write(sshd.Event{Event: "direct", Session: id, Peer: peer, Remote: remote, Via: Via, Command: command})

	exited := make(chan struct{})
	// 控制端 → 子进程。连接读到头（控制端走了）就关掉子进程的输入，给它 stopGrace 自己收场。
	go func() {
		io.Copy(stdin, nc)
		stopGrants()
		stdin.Close()
		select {
		case <-exited:
		case <-sctx.Done():
		case <-time.After(stopGrace):
			cancel()
		}
	}()
	// 子进程 → 控制端。写不出去（控制端走了）就断开连接，接着把输出读掉，免得子进程卡在写上。
	copied := make(chan struct{})
	go func() {
		defer close(copied)
		io.Copy(nc, stdout)
		nc.Close()
		io.Copy(io.Discard, stdout)
	}()
	werr := cmd.Wait()
	close(exited)
	// 子进程退出了：给它最后的帧一点时间送出去。控制端失联（不读、也没断开）时写会一直卡着，到点就断开。
	select {
	case <-copied:
	case <-time.After(drainGrace):
		nc.Close()
		stdout.Close()
		<-copied
	}
	stdout.Close()
	code := exitCode(werr)
	s.logf("direct: session %s ended (exit %d)", id, code)
	s.Log.Write(sshd.Event{Event: "end", Session: id, Peer: peer, Remote: remote, Via: Via, Exit: &code})
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		if c := ee.ExitCode(); c >= 0 {
			return c
		}
		return 128
	}
	return 1
}
