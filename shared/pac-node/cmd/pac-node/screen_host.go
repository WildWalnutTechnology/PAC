package main

// macOS 上只有 PAC App 启动的 Pac screen-host 执行屏幕和键鼠操作。
// 「开机即在线」后台服务经 screen-host.sock 转发请求。App 退出后返回
// pac_app_not_running，避免由后台服务另行申请系统许可。
//
// 连接协议：客户端先发一行 JSON {"args":[…],"env":{…}}，之后双方都发帧：
// 1 字节类型 + 4 字节大端长度 + 内容。客户端发 i（stdin）、c（stdin 结束）；
// 服务端发 o（stdout）、e（stderr）、x（退出码，4 字节大端有符号整数）。

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"os/user"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/direct"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/version"
)

const (
	// envScreenHosted 标记 screen-host 启动的命令：它们自己执行，不再转发。
	envScreenHosted      = "PAC_NODE_SCREEN_HOSTED"
	screenHostSocketName = "screen-host.sock"
	codePacAppNotRunning = "pac_app_not_running"

	hostFrameStdin    = 'i'
	hostFrameStdinEOF = 'c'
	hostFrameStdout   = 'o'
	hostFrameStderr   = 'e'
	hostFrameExit     = 'x'
	// Only on the private App socket. Never forward these frames to the
	// controller's stdin, stdout, logs or the command environment.
	hostFrameRTCRequest = 'r'
	hostFrameRTCReply   = 'R'
	hostFrameMax        = 4 << 20
	hostHeaderMax       = 64 << 10
)

var errPacAppNotRunning = errors.New("这台 Mac 上的 PAC 没有在运行。远程查看屏幕和操作键鼠由 PAC 执行，请先打开 PAC。")

// screenHostEnv 是转给 Pac 执行的命令能带过去的环境变量；其余一律不收。
var screenHostEnv = []string{
	envScreenFile, envScreenLog, envDirectPort,
	sshd.EnvPeer, sshd.EnvSession, sshd.EnvPeerFingerprint, sshd.EnvScreenChannel,
	screen.ControllerKeyEnv, screen.TargetDeviceEnv, direct.EnvVolcRTC,
}

// 只转发这些子命令。
var screenHostCommands = []string{"info", "permissions", "snapshot", "input", "windows", "clipboard", "share"}

type screenHostRequest struct {
	Args      []string          `json:"args"`
	Env       map[string]string `json:"env"`
	RTC       bool              `json:"rtc,omitempty"`
	Renewable bool              `json:"renewable,omitempty"`
	issue     direct.RTCIssuer
}

// pacAppDeviceDir 是这台 Mac 上 Pac 的设备目录；config 不是它的 screen.json 时返回空。
// 目录取自操作系统账户，不取自 SSH 传来的参数。
func pacAppDeviceDir(config string) string {
	if runtime.GOOS != "darwin" || config == "" {
		return ""
	}
	owner, err := user.Current()
	if err != nil || owner.Uid == "0" {
		return ""
	}
	return appDeviceDirForConfig(owner.HomeDir, config)
}

func appDeviceDirForConfig(home, config string) string {
	dir := filepath.Join(home, ".pac", "userdata", "pac", "device")
	if config == filepath.Join(dir, "screen.json") {
		return dir
	}
	// 开发版的目录随工作区变化。只信任 App 注册的目录，不能用命令行参数指定转发目标。
	dir = registeredDeviceDir(home)
	if dir != "" && config == filepath.Join(dir, "screen.json") && isAppNodeDir(dir) {
		return dir
	}
	return ""
}

// Darwin 的 sun_path 只有 104 字节，需留一字节给结尾。服务和桌面进程的
// 工作目录、HOME 和 TMPDIR 可能不同，长路径统一映射到系统账户的私有目录。
func screenHostAddress(socket string) (string, error) {
	if runtime.GOOS != "darwin" || len(socket) < 104 {
		return socket, nil
	}
	owner, err := user.Current()
	if err != nil {
		return "", err
	}
	id := sha256.Sum256([]byte(filepath.Clean(socket)))
	address := filepath.Join(owner.HomeDir, ".pac", fmt.Sprintf("screen-%x.sock", id[:16]))
	if len(address) >= 104 {
		return "", fmt.Errorf("screen host socket path too long: %s", address)
	}
	return address, nil
}

// screenConfigArg 是这次命令用的 screen.json：--config 优先，否则是环境变量。
func screenConfigArg(args []string) string {
	for i, a := range args {
		if a == "--config" || a == "-config" {
			if i+1 < len(args) {
				return args[i+1]
			}
		}
		for _, p := range []string{"--config=", "-config="} {
			if v, ok := strings.CutPrefix(a, p); ok {
				return v
			}
		}
	}
	return os.Getenv(envScreenFile)
}

// screenViaApp 把 App 管理的设备上的屏幕命令交给 Pac 执行。handled 为 false 时照原样在本进程执行。
func screenViaApp(ctx context.Context, args []string) (code int, handled bool) {
	if os.Getenv(envScreenHosted) != "" || len(args) == 0 || !slices.Contains(screenHostCommands, args[0]) {
		return 0, false
	}
	dir := pacAppDeviceDir(screenConfigArg(args))
	if dir == "" {
		return 0, false
	}
	env := map[string]string{}
	for _, k := range screenHostEnv {
		if v, ok := os.LookupEnv(k); ok {
			env[k] = v
		}
	}
	req := screenHostRequest{Args: args, Env: env}
	if mode := os.Getenv(direct.EnvRTCPipe); args[0] == "share" && (mode == "1" || mode == "2") {
		req.RTC, req.Renewable, req.issue = true, mode == "2", direct.RequestScreenRTC
	}
	code, err := runViaScreenHost(ctx, filepath.Join(dir, screenHostSocketName), req, os.Stdin, os.Stdout, os.Stderr)
	if err != nil {
		writeScreenHostError(os.Stdout, args[0], err)
		return 1, true
	}
	return code, true
}

func writeScreenHostError(w io.Writer, command string, err error) {
	msg := err.Error()
	if command == "share" {
		_ = json.NewEncoder(w).Encode(map[string]string{"type": "error", "message": msg})
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": codePacAppNotRunning, "message": msg})
}

func writeHostFrame(w io.Writer, kind byte, p []byte) error {
	var head [5]byte
	head[0] = kind
	binary.BigEndian.PutUint32(head[1:], uint32(len(p)))
	if _, err := w.Write(head[:]); err != nil {
		return err
	}
	_, err := w.Write(p)
	return err
}

func readHostFrame(r *bufio.Reader) (byte, []byte, error) {
	var head [5]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return 0, nil, err
	}
	n := binary.BigEndian.Uint32(head[1:])
	if n > hostFrameMax {
		return 0, nil, fmt.Errorf("screen host frame too large (%d)", n)
	}
	p := make([]byte, n)
	if _, err := io.ReadFull(r, p); err != nil {
		return 0, nil, err
	}
	return head[0], p, nil
}

// runViaScreenHost 连上 Pac 的 screen-host，跑完一条命令，返回它的退出码。
// 连不上时返回 errPacAppNotRunning；连上之后断开算失败（退出码 1）。
func runViaScreenHost(ctx context.Context, socket string, req screenHostRequest, stdin io.Reader, stdout, stderr io.Writer) (int, error) {
	socket, err := screenHostAddress(socket)
	if err != nil {
		return 1, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	dialer := net.Dialer{Timeout: 3 * time.Second}
	conn, err := dialer.DialContext(ctx, "unix", socket)
	if err != nil {
		return 1, errPacAppNotRunning
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	head, err := json.Marshal(req)
	if err != nil {
		return 1, err
	}
	var wmu sync.Mutex
	if _, err := conn.Write(append(head, '\n')); err != nil {
		return 1, errPacAppNotRunning
	}
	go func() {
		buf := make([]byte, 32<<10)
		for {
			n, rerr := stdin.Read(buf)
			if n > 0 {
				wmu.Lock()
				werr := writeHostFrame(conn, hostFrameStdin, buf[:n])
				wmu.Unlock()
				if werr != nil {
					return
				}
			}
			if rerr != nil {
				wmu.Lock()
				_ = writeHostFrame(conn, hostFrameStdinEOF, nil)
				wmu.Unlock()
				return
			}
		}
	}()
	var outstanding atomic.Bool
	r := bufio.NewReader(conn)
	for {
		kind, p, err := readHostFrame(r)
		if err != nil {
			fmt.Fprintln(stderr, "PAC 的屏幕服务中断了：", err)
			return 1, nil
		}
		switch kind {
		case hostFrameRTCRequest:
			if !req.RTC || req.issue == nil || len(p) != 0 || !outstanding.CompareAndSwap(false, true) {
				return 1, nil
			}
			issue := req.issue
			if !req.Renewable {
				req.issue = nil
			}
			// Renewal must not stall the live control stream or its heartbeat.
			go func() {
				data, issueErr := issue(ctx)
				defer clear(data)
				if errors.Is(issueErr, direct.ErrScreenRTCRevoked) || len(data) > direct.MaxRTCResponse || ctx.Err() != nil {
					conn.Close()
					return
				}
				if issueErr != nil || len(data) == 0 {
					if !req.Renewable {
						conn.Close()
						return
					}
					data = nil
				}
				wmu.Lock()
				outstanding.Store(false)
				err := writeHostFrame(conn, hostFrameRTCReply, data)
				wmu.Unlock()
				if err != nil {
					conn.Close()
				}
			}()
		case hostFrameStdout:
			if _, err := stdout.Write(p); err != nil {
				return 1, nil
			}
		case hostFrameStderr:
			_, _ = stderr.Write(p)
		case hostFrameExit:
			if len(p) != 4 {
				return 1, nil
			}
			return int(int32(binary.BigEndian.Uint32(p))), nil
		}
	}
}

// screenHost 在 Pac 的子进程里监听 screen-host.sock，为每个连接启动一次 `<program> screen …`。
type screenHost struct {
	program string
	baseEnv []string
	logf    func(string, ...any)
}

func cmdScreenHost(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("screen-host", flag.ContinueOnError)
	socket := fs.String("socket", "", "监听的 Unix socket（App 的设备目录里的 screen-host.sock）")
	if err := fs.Parse(args); err != nil || *socket == "" || fs.NArg() != 0 {
		fmt.Fprintln(os.Stderr, "usage:", version.CommandName, "screen-host --socket PATH")
		return 2
	}
	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, version.CommandName+":", err)
		return 1
	}
	ctx, cancel := signal.NotifyContext(ctx, syscall.SIGTERM, syscall.SIGHUP)
	defer cancel()
	// Pac 退出（包括崩溃）后不留下孤儿：父进程变了就退出。
	parent := os.Getppid()
	go func() {
		t := time.NewTicker(2 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if os.Getppid() != parent {
					cancel()
					return
				}
			}
		}
	}()
	h := &screenHost{program: exe, baseEnv: os.Environ(), logf: log.Printf}
	if err := h.serve(ctx, *socket); err != nil {
		fmt.Fprintln(os.Stderr, version.CommandName+":", err)
		return 1
	}
	return 0
}

func (h *screenHost) serve(ctx context.Context, socket string) error {
	address, err := screenHostAddress(socket)
	if err != nil {
		return err
	}
	if address != socket {
		if err := os.MkdirAll(filepath.Dir(address), 0700); err != nil {
			return err
		}
		socket = address
	}
	if err := removeStaleHostSocket(socket); err != nil {
		return err
	}
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return err
	}
	ln.SetUnlinkOnClose(true)
	defer ln.Close()
	if err := os.Chmod(socket, 0o600); err != nil {
		return err
	}
	stop := context.AfterFunc(ctx, func() { ln.Close() })
	defer stop()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		conn, err := ln.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			h.handle(ctx, conn)
		}()
	}
}

// removeStaleHostSocket 删掉上次没清理的 socket；另一个 screen-host 还在听时报错。
func removeStaleHostSocket(socket string) error {
	st, err := os.Lstat(socket)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if st.Mode()&os.ModeSocket == 0 {
		return fmt.Errorf("%s exists and is not a socket", socket)
	}
	if c, err := net.DialTimeout("unix", socket, 500*time.Millisecond); err == nil {
		c.Close()
		return fmt.Errorf("another screen host is listening on %s", socket)
	}
	return os.Remove(socket)
}

func (h *screenHost) env(req map[string]string) []string {
	env := make([]string, 0, len(h.baseEnv)+len(screenHostEnv)+1)
	for _, kv := range h.baseEnv {
		k, _, _ := strings.Cut(kv, "=")
		if k == envScreenHosted || k == direct.EnvRTCPipe || slices.Contains(screenHostEnv, k) {
			continue
		}
		env = append(env, kv)
	}
	for _, k := range screenHostEnv {
		if v, ok := req[k]; ok {
			env = append(env, k+"="+v)
		}
	}
	return append(env, envScreenHosted+"=1")
}

func (h *screenHost) handle(parent context.Context, conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReaderSize(conn, 64<<10)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	line, err := r.ReadSlice('\n')
	_ = conn.SetReadDeadline(time.Time{})
	var wmu sync.Mutex
	exit := func(code int) {
		var p [4]byte
		binary.BigEndian.PutUint32(p[:], uint32(int32(code)))
		wmu.Lock()
		_ = writeHostFrame(conn, hostFrameExit, p[:])
		wmu.Unlock()
	}
	var req screenHostRequest
	if err != nil || len(line) > hostHeaderMax || json.Unmarshal(line, &req) != nil ||
		len(req.Args) == 0 || !slices.Contains(screenHostCommands, req.Args[0]) {
		wmu.Lock()
		_ = writeHostFrame(conn, hostFrameStderr, []byte(version.CommandName+" screen-host: invalid request\n"))
		wmu.Unlock()
		exit(2)
		return
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	cmd := exec.CommandContext(ctx, h.program, append([]string{"screen"}, req.Args...)...)
	cmd.Env = h.env(req.Env)
	// 控制端断开后给命令一点时间松开按住的键，再结束它。
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 2 * time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		exit(1)
		return
	}
	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()
	var issue direct.RTCIssuer
	var pending chan chan []byte
	if req.RTC && req.Args[0] == "share" && directScreenSession(req.Env[sshd.EnvSession]) && req.Env[direct.EnvVolcRTC] != "" {
		pending = make(chan chan []byte, 1)
		issue = func(ctx context.Context) ([]byte, error) {
			reply := make(chan []byte, 1)
			select {
			case pending <- reply:
			default:
				return nil, direct.ErrScreenRTCRevoked
			}
			wmu.Lock()
			err := writeHostFrame(conn, hostFrameRTCRequest, nil)
			wmu.Unlock()
			if err != nil {
				return nil, direct.ErrScreenRTCRevoked
			}
			select {
			case data := <-reply:
				if len(data) == 0 {
					return nil, errors.New("temporary screen RTC failure")
				}
				return data, nil
			case <-ctx.Done():
				// Do not let a late reply satisfy a subsequent request.
				return nil, direct.ErrScreenRTCRevoked
			}
		}
	}
	if err := direct.StartScreenCommand(ctx, cmd, issue, req.Renewable); err != nil {
		wmu.Lock()
		_ = writeHostFrame(conn, hostFrameStderr, []byte(err.Error()+"\n"))
		wmu.Unlock()
		exit(1)
		return
	}
	if h.logf != nil {
		h.logf("screen-host: screen %s (peer %s)", req.Args[0], req.Env[sshd.EnvPeer])
	}
	// 读控制端：stdin 转给命令；连接断了就先关 stdin，过一会儿还没结束再停掉它。
	go func() {
		defer stdin.Close()
		for {
			kind, p, err := readHostFrame(r)
			if err != nil {
				stdin.Close()
				select {
				case <-ctx.Done():
				case <-time.After(2 * time.Second):
					cancel()
				}
				return
			}
			switch kind {
			case hostFrameRTCReply:
				if (!req.Renewable && len(p) == 0) || len(p) > direct.MaxRTCResponse {
					clear(p)
					cancel()
					return
				}
				select {
				case reply := <-pending:
					reply <- p
				default:
					clear(p)
					cancel()
					return
				}
			case hostFrameStdin:
				if _, err := stdin.Write(p); err != nil {
					// 命令不再读 stdin；继续读帧以发现断开。
					continue
				}
			case hostFrameStdinEOF:
				stdin.Close()
			}
		}
	}()
	var copies sync.WaitGroup
	pump := func(kind byte, src io.Reader) {
		defer copies.Done()
		buf := make([]byte, 32<<10)
		for {
			n, err := src.Read(buf)
			if n > 0 {
				wmu.Lock()
				werr := writeHostFrame(conn, kind, buf[:n])
				wmu.Unlock()
				if werr != nil {
					cancel()
				}
			}
			if err != nil {
				return
			}
		}
	}
	copies.Add(2)
	go pump(hostFrameStdout, stdout)
	go pump(hostFrameStderr, stderr)
	copies.Wait()
	code := 0
	if err := cmd.Wait(); err != nil {
		code = 1
		var ee *exec.ExitError
		if errors.As(err, &ee) && ee.ExitCode() >= 0 {
			code = ee.ExitCode()
		}
	}
	exit(code)
}
