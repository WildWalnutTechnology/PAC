// pac-node：PAC 的设备程序。同一份程序两种角色：
// 在你的设备上负责连接的第一跳和借出硬件；在云电脑上只负责接住私网来的 SSH 连接。
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/caps"
	"github.com/wuzihuang/pac/pac-node/internal/channel"
	"github.com/wuzihuang/pac/pac-node/internal/cloud"
	"github.com/wuzihuang/pac/pac-node/internal/direct"
	"github.com/wuzihuang/pac/pac-node/internal/grants"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
	"github.com/wuzihuang/pac/pac-node/internal/update"
	"github.com/wuzihuang/pac/pac-node/internal/version"
	"github.com/wuzihuang/pac/pac-node/internal/wsrpc"
)

var usage = strings.ReplaceAll(`pac-node — PAC 设备程序

用法：
  pac-node version
  pac-node up      --control-url URL [--authkey KEY | --authkey-file FILE] --hostname NAME --state-dir DIR [--socks 127.0.0.1:1055] [--status 127.0.0.1:1056]
                   [--expose-file FILE]            设备节点：按文件把本机回环端口开到私网上，只放行本账户的设备和云电脑
                   [--ssh-file FILE [--ssh-host-key FILE] [--ssh-log FILE] [--ssh-gateway-dir DIR]]
                                                   设备节点：在私网的 22 端口上提供 SSH，只放行文件里列出的云电脑；
                                                   同时在 3780 端口上接受本账户设备的直连远程屏幕（--no-direct 关掉）
  pac-node status  [--status 127.0.0.1:1056] [--host CLOUD_HOST]
  pac-node proxy   [--socks ADDR | --state-dir DIR --control-url URL [--authkey-file FILE] [--hostname NAME]] HOST PORT
  pac-node proxy   --unix SOCKET
  pac-node route-proxy --config FILE
  pac-node relay-gateway --listen :443 --cert FILE --key FILE
  pac-node relay-cloud                              ACO 连接接入网关，只转发到本机 SSH
  pac-node connection-watch REVISION                ACO 等待连接策略变更，注册令牌从标准输入读取
  pac-node relay-connect --ticket-file FILE         OpenSSH 的一次性中继连接
  pac-node cloud   --control-url URL [--authkey KEY | --authkey-file FILE] --hostname NAME --state-dir DIR [--ssh-target 127.0.0.1:22] [--status ADDR] [--socks ADDR]
  pac-node device  [--config FILE] [--control 127.0.0.1:1057] [--confirm-dialog]
                                                   连上云电脑的设备通道并保持；本机控制端点给 App 菜单栏用
  pac-node device init [--config FILE] [--name N] [--device-id ID] [--cloud-host H] [--cloud-port 22] [--host-key K]
                       [--route tailnet|relay|ssh-jump|http-connect|direct] [--socks ADDR] [--status ADDR] [--grants FILE] [--force-keys]
  pac-node keys    [--config FILE] [--json]        打印登记设备要用的两把公钥
  pac-node grants  [--file FILE] show | allow CAP | deny CAP | add-root PATH --mode ro|rw | remove-root PATH
                   | set-workdir PATH | deny-cmd NAME | by-bot BOT CAP... | note TEXT | add-port N | remove-port N
                   | pause | resume | pending | confirm ID | reject ID
  pac-node join    --name NAME [--control-plane URL] [--config FILE]   无界面的服务器：显示配对码，在 App 里输入后完成登记
  pac-node install --code CODE [--system] [--user USER] [--name NAME] [--no-cloud-control] [--dir DIR]
                                                   Linux 服务器：用 App 里生成的一次性安装码登记成账户的设备，装成开机自启（--system 装成系统级服务，重启无需登录）
  pac-node run     [--dir DIR] [--no-direct]       install 装的服务跑的命令：设备节点，加上和账户的同步和自动更新
  pac-node cloud-control on|off|status [--dir DIR] install 装的设备：是否允许云电脑经 SSH 控制这台设备
  pac-node wake-helper [--dir DIR] allow DEVICE_ID MAC | forget DEVICE_ID   为同网段的指定设备代发唤醒包
  pac-node uninstall [--dir DIR] [--local-only]    停服务并删除文件。迁移后用 --local-only 保留账户里的原设备
  pac-node update [--version X | --from FILE --manifest-file F --sig-file F] [--status] [--rollback]   换成新版本（只装签过名的发布版，起不来自动换回）
  pac-node update --auto on|off|status             install 装的设备：自动更新（默认开）
  pac-node app-update request|status               PAC 自带的节点：检查并安装更新，或看进度（JSON）
  pac-node app-service install --program P --user U --home H --log L -- up … | uninstall | status
                                                   PAC 自带的节点：开机即在线（macOS LaunchDaemon，Windows 登录时的计划任务），以 U 的身份运行
  pac-node caps                                    列出本机实现的能力和是否可用
  pac-node screen info | snapshot | input | permissions | share      屏幕与键鼠（macOS）：截屏、点击、输入；详见 pac-node screen
  pac-node try [--grants FILE] [--state-dir DIR] CAP [ARGS_JSON]   在本机按授权执行一次能力（调试用，不连云电脑）
`, "pac-node", version.CommandName)

func isMacAppProgram(path string) bool {
	return strings.HasSuffix(path, ".app/Contents/Resources/pac/Pac")
}

func main() {
	log.SetFlags(log.LstdFlags)
	log.SetOutput(os.Stderr)
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	cmd, args := os.Args[1], os.Args[2:]
	var err error
	switch cmd {
	case "version", "--version", "-v":
		// ACO 通过 SSH 解析固定格式的版本行，协议标识不随 App 的进程名改变。
		name := version.CommandName
		if os.Getenv(envNodeBin) != "" {
			name = "pac-node"
		}
		fmt.Printf("%s %s (protocol %d, %s/%s)\n", name, version.Version, version.Protocol, runtime.GOOS, runtime.GOARCH)
	case "up":
		err = cmdUp(ctx, args, false, nil)
	case "status":
		err = cmdStatus(ctx, args)
	case "route-proxy":
		err = cmdRouteProxy(ctx, args)
	case "proxy":
		err = cmdProxy(ctx, args)
	case "relay-cloud", "relay-connect", "relay-gateway":
		err = cmdRelay(ctx, cmd, args)
	case "connection-watch":
		err = cmdConnectionWatch(ctx, args)
	case "cloud":
		err = cmdCloud(ctx, args)
	case "device":
		err = cmdDevice(ctx, args)
	case "keys":
		err = cmdKeys(args)
	case "join":
		err = cmdJoin(ctx, args)
	case "install-capabilities":
		fmt.Println("reinstall-v1")
	case "install":
		err = cmdInstall(ctx, args)
	case "run":
		err = cmdRun(ctx, args)
	case "cloud-control":
		err = cmdCloudControl(args)
	case "wake-helper":
		err = cmdWakeHelper(args)
	case "uninstall":
		err = cmdUninstall(ctx, args)
	case "update":
		os.Exit(cmdUpdate(ctx, args))
	case "app-update":
		os.Exit(cmdAppUpdate(args))
	case "app-service":
		os.Exit(cmdAppService(ctx, args))
	case "grants":
		err = cmdGrants(args)
	case "ws-rpc":
		err = wsrpc.NewServer().Serve(ctx, os.Stdin, os.Stdout)
	case "caps":
		err = cmdCaps()
	case "try":
		err = cmdTry(ctx, args)
	case "folder-source":
		err = cmdFolderSource(ctx)
	case "clipboard-transfer":
		err = cmdClipboardTransfer(ctx)
	case "screen":
		os.Exit(cmdScreen(ctx, args))
	case "screen-host":
		os.Exit(cmdScreenHost(ctx, args))
	case "agent-screen":
		os.Exit(cmdAgentScreen(ctx, args))
	case "help", "-h", "--help":
		fmt.Print(usage)
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n%s", cmd, usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, version.CommandName+":", err)
		if channel.IsHostKeyMismatch(err) {
			os.Exit(3)
		}
		os.Exit(1)
	}
}

// tsnetFlags 注册入网参数。
func tsnetFlags(fs *flag.FlagSet) *tunnel.TsnetConfig {
	c := &tunnel.TsnetConfig{}
	fs.StringVar(&c.ControlURL, "control-url", "", "headscale 地址")
	fs.StringVar(&c.AuthKey, "authkey", "", "一次性入网凭证（只在第一次入网时需要；也可用环境变量 PAC_TS_AUTHKEY）")
	fs.StringVar(&c.AuthKeyFile, "authkey-file", "", "从文件读入网凭证")
	fs.StringVar(&c.Hostname, "hostname", "", "私网里的主机名")
	fs.StringVar(&c.StateDir, "state-dir", "", "状态目录，保存节点密钥")
	fs.BoolVar(&c.Verbose, "verbose", false, "输出 tsnet 的内部日志")
	return c
}

// applyControlURLFile 用入网凭证旁边的 control-url 文件（App 每次登记时写）代替 --control-url。
// 「开机即在线」的系统服务带着装它时的地址启动，改它要管理员权限；账户换了网络（Headscale 和
// 控制面自己的 /api/net 之间）时，App 写这个文件再让节点重启，节点就到新的网络去。
func applyControlURLFile(c *tunnel.TsnetConfig, logf func(string, ...any)) {
	if c.AuthKeyFile == "" {
		return
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(c.AuthKeyFile), "control-url"))
	if err != nil {
		return
	}
	u, err := url.Parse(strings.TrimSpace(string(b)))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		logf("up: ignoring control-url file: not a web address")
		return
	}
	if u.String() != c.ControlURL {
		logf("up: control URL %s (from the control-url file)", u.String())
		c.ControlURL = u.String()
	}
}

func cmdUp(ctx context.Context, args []string, macAppService bool, ready func()) error {
	return runUp(ctx, args, macAppService, ready, false)
}

// The App waits 15s for the service to exit. Allow two 2s update checks
// and keep the state lock until the node has stopped or the OS reclaims it.
const nodeShutdownLimit = 10 * time.Second

func guardNodeShutdown(ctx context.Context) func() {
	finished := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		// Logging can itself be blocked. Never put it on the hard exit path.
		warn := time.AfterFunc(nodeShutdownLimit/2, func() {
			log.Printf("up: shutdown still pending, will force exit after %s", nodeShutdownLimit)
		})
		defer warn.Stop()
		select {
		case <-finished:
		case <-time.After(nodeShutdownLimit):
			os.Exit(1)
		}
	})
	return func() {
		stop()
		close(finished)
	}
}

func runUp(ctx context.Context, args []string, macAppService bool, ready func(), stateLocked bool) error {
	guardUpdate()
	// 磁盘上换成了新版本时节点自己停下，由系统服务拉起新程序。
	ctx, stopForUpdate := context.WithCancel(ctx)
	defer stopForUpdate()
	// Updates and health checks cancel this child while the service's parent stays live.
	disarm := guardNodeShutdown(ctx)
	defer disarm()
	fs := flag.NewFlagSet("up", flag.ExitOnError)
	tc := tsnetFlags(fs)
	socks := fs.String("socks", "127.0.0.1:1055", "本机 SOCKS5 端口（只能是回环地址）")
	statusAddr := fs.String("status", "127.0.0.1:1056", "本机状态端点，空为不开")
	exposeFile := fs.String("expose-file", "", "设备节点：开到私网上的本机端口（JSON，App 写，每两秒重读）")
	sshFile := fs.String("ssh-file", "", "设备节点：放行哪些云电脑经 SSH 控制本机（JSON，App 写，每两秒重读）；不给就不开 SSH")
	sshHostKey := fs.String("ssh-host-key", "", "SSH 主机密钥（没有就生成，公钥写在 FILE.pub）；默认在 --ssh-file 旁边的 ssh_host_ed25519_key")
	sshLog := fs.String("ssh-log", "", "SSH 活动记录（一行一个 JSON）")
	sshGatewayDir := fs.String("ssh-gateway-dir", "", "设备节点：仅中继模式下的反向通道 Unix 套接字目录（0700，路径要短），不指定则不开启套接字")
	accountDir := fs.String("account-dir", "", "pac-node install 的安装目录：入网后和账户同步（pac-node run 自己带上，不用手写）")
	gatewayFilePath := fs.String("gateway-file", "", "设备节点：仅中继模式的云电脑名单（JSON，由 PAC 写入，每五秒重读），通道密钥在同目录的 gateway_ed25519_key")
	noDirect := fs.Bool("no-direct", false, "设备节点：不在私网的 3780 端口上接受设备间直连的远程屏幕（默认带 --ssh-file 时接受）")
	fs.Parse(args)
	if err := mustLoopback(*socks); err != nil {
		return err
	}
	if !stateLocked {
		unlockNode, err := lockNodeState(tc.StateDir)
		if err != nil {
			return err
		}
		defer unlockNode()
	}
	var restartRequested func() bool
	if macAppService && tc.AuthKeyFile != "" {
		restartRequested = serviceRestartWatcher(tc.AuthKeyFile)
	}
	readyCh := make(chan struct{})
	go watchUpdate(ctx, stopForUpdate, restartRequested, readyCh)
	applyControlURLFile(tc, log.Printf)
	var sshSrv *sshd.Server
	var selfPath, screenFile string
	if *sshFile != "" {
		if *sshHostKey == "" {
			*sshHostKey = filepath.Join(filepath.Dir(*sshFile), "ssh_host_ed25519_key")
		}
		hostKey, _, err := sshd.LoadOrCreateHostKey(*sshHostKey)
		if err != nil {
			return err
		}
		sshSrv = &sshd.Server{Path: *sshFile, HostKey: hostKey, Log: &sshd.ActivityLog{Path: *sshLog}, Logf: log.Printf, GatewayDir: *sshGatewayDir}
		// 经 SSH 进来的命令靠这几项找到这个程序和屏幕开关：登录 shell 的 PATH 里没有 App 私有的目录。
		if exe, err := os.Executable(); err == nil {
			screenFile = filepath.Join(filepath.Dir(*sshFile), "screen.json")
			selfPath = exe
			sshSrv.Env = []string{envNodeBin + "=" + exe, envScreenFile + "=" + screenFile, envScreenLog + "=" + *sshLog}
			if runtime.GOOS == "windows" && os.Getenv(sshd.EnvWindowsH264) == "1" {
				sshSrv.Env = append(sshSrv.Env, sshd.EnvWindowsH264+"=1")
			}
		}
	}
	// 仅中继模式的反向通道由节点自己连：没有 App 的设备从账户同步拿名单，装了 App 的设备读 App 写的文件。
	var links *gatewayLinks
	var acct *nodeAccount
	if *accountDir != "" && sshSrv != nil {
		if a, aerr := loadAccount(*accountDir); aerr == nil {
			acct = a
			sshSrv.Env = append(sshSrv.Env, "PAC_NODE_SCREEN_TARGET="+a.DeviceID)
			links = newGatewayLinks(*accountDir, a.DeviceID, sshSrv)
		}
	} else if *gatewayFilePath != "" && sshSrv != nil {
		var gerr error
		if links, gerr = prepareGatewayFile(*gatewayFilePath, sshSrv); gerr != nil {
			return gerr
		}
	}
	if *accountDir != "" && acct == nil {
		acct, _ = loadAccount(*accountDir)
	}
	// 设备间直连：SSH 开着的设备节点都听 3780；经 SSH 进来的命令从这一项知道（screen info 的 share.direct）。
	wantDirect := sshSrv != nil && selfPath != "" && !*noDirect
	if wantDirect {
		sshSrv.Env = append(sshSrv.Env, directPortEnv())
	}
	n, err := tunnel.StartNode(ctx, *tc, log.Printf)
	if err != nil {
		if ctx.Err() != nil {
			return nil // An interrupted join must give way to the replacement process.
		}
		return &nodeStartError{err: err}
	}
	var hs *http.Server
	fw := &tunnel.Forwards{Dial: n.Dial, Logf: log.Printf}
	defer func() {
		stopForUpdate() // A listener setup error can also start teardown.
		if hs != nil {
			hs.Close()
		}
		fw.Close()
		n.Close()
	}()
	if ctx.Err() != nil {
		return nil
	}
	var healthMu sync.Mutex
	var healthErr error
	failHealth := func(herr error) {
		healthMu.Lock()
		if healthErr == nil {
			healthErr = herr
		}
		healthMu.Unlock()
		stopForUpdate()
	}
	close(readyCh)
	if ready != nil {
		ready()
	}
	go watchNodeHealth(ctx, n, *accountDir, failHealth)
	if sshSrv != nil {
		sshSrv.Listen = func() (net.Listener, error) { return n.Listen("tcp", ":22") }
		sshSrv.Classify = n.ClassifyPeer
		go sshSrv.Run(ctx)
	}
	var directSrv *direct.Server
	if wantDirect {
		directSrv = newDirectServer(n, sshSrv, *sshFile, selfPath, *accountDir)
		go directSrv.Run(ctx)
	}
	ln, err := net.Listen("tcp", *socks)
	if err != nil {
		return err
	}
	go func() { <-ctx.Done(); ln.Close() }()
	var ex *tunnel.Exposer
	if *exposeFile != "" {
		ex = &tunnel.Exposer{
			Path:     *exposeFile,
			Listen:   func(port int) (net.Listener, error) { return n.Listen("tcp", fmt.Sprintf(":%d", port)) },
			Classify: n.Classify,
			Logf:     log.Printf,
		}
		ex.Reload(ctx)
		go ex.Run(ctx)
	}
	if *statusAddr != "" {
		if err := mustLoopback(*statusAddr); err != nil {
			return err
		}
		sl, err := net.Listen("tcp", *statusAddr)
		if err != nil {
			return err
		}
		mux := http.NewServeMux()
		status := tunnel.StatusServerWith(n, fw, ex)
		if acct != nil && acct.Generation != "" {
			// The installer must only accept a response from this generation.
			generation, base := acct.Generation, status
			status = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("X-PAC-Install", generation)
				base.ServeHTTP(w, r)
			})
		}
		mux.Handle("/", statusWithScreenSessions(status, func() int {
			return screenSessions(sshSrv, directSrv)
		}))
		if links != nil {
			// App 看到这个端点就知道节点自己建立反向通道，不用 App 再开一条。
			mux.HandleFunc("/gateway", func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("content-type", "application/json")
				json.NewEncoder(w).Encode(map[string]any{"links": links.Status()})
			})
		}
		if sshSrv != nil {
			mux.Handle("/ssh", sshSrv.StatusHandler())
			if directSrv != nil {
				// App 装更新前看这里：有直连的屏幕会话时不装（契约第 9 节）。
				mux.Handle("/direct", directStatusHandler(directSrv))
			}
			if selfPath != "" {
				mux.Handle("/screen", screenHandler(selfPath, screenFile, *sshLog))
			}
		}
		hs = &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
		go hs.Serve(sl)
	}
	if *accountDir != "" {
		gateways := func([]gatewayTarget) {}
		if acct != nil && links != nil {
			gateways = func(targets []gatewayTarget) {
				// Apply the new allowlist before accepting a freshly restored channel.
				sshSrv.Reload()
				links.Set(ctx, targets)
			}
		}
		var onNode func(*update.Offer)
		if acct != nil {
			au := newAutoUpdater(*accountDir, acct.DeviceID, func() bool { return nodeBusy(sshSrv, directSrv) })
			go au.Run(ctx)
			onNode = au.Offer
		}
		go accountLoop(ctx, *accountDir, gateways, onNode)
	} else if links != nil {
		go watchGatewayFile(ctx, *gatewayFilePath, links)
	}
	if st, err := n.Status(ctx); err == nil {
		log.Printf("up: joined tailnet as %s %v; SOCKS5 on %s, status on %s", st.Hostname, st.IPs, *socks, *statusAddr)
	}
	err = tunnel.ServeSOCKS(ln, n.Dial, log.Printf)
	healthMu.Lock()
	herr := healthErr
	healthMu.Unlock()
	if herr != nil {
		log.Printf("up: %v", herr)
		return herr
	}
	if ctx.Err() != nil {
		return nil
	}
	return err
}

// watchNodeHealth 定期检查私网节点状态：如果节点凭证被吊销（NeedsLogin）或持续数分钟不在 Running，
// 主动退出让服务管理器重启并触发重新入网，避免进程活着但永远掉线。
func watchNodeHealth(ctx context.Context, n *tunnel.Node, accountDir string, fail func(error)) {
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	bad := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		sctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		st, err := n.Status(sctx)
		cancel()
		if ctx.Err() != nil {
			return
		}
		if err == nil && st.BackendState == "Running" {
			bad = 0
			continue
		}
		if err == nil && st.BackendState == "NeedsLogin" {
			if accountDir != "" {
				writeFailures(accountDir, startFailureLimit)
			}
			fail(errors.New("health: tailnet backend state is NeedsLogin; restarting to rejoin"))
			return
		}
		bad++
		if bad >= 6 {
			state := ""
			if st != nil {
				state = st.BackendState
			}
			fail(fmt.Errorf("health: tailnet backend not Running for 3m (state=%q, err=%v); restarting", state, err))
			return
		}
	}
}

func mustLoopback(addr string) error {
	h, _, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	ip := net.ParseIP(h)
	if h != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return fmt.Errorf("%s: must listen on a loopback address", addr)
	}
	return nil
}

func cmdStatus(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("status", flag.ExitOnError)
	addr := fs.String("status", "127.0.0.1:1056", "`pac-node up` 的状态端点")
	host := fs.String("host", "", "查询到这个对端的路径（会 ping 一次）")
	fs.Parse(args)
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if *host != "" {
		pp, err := tunnel.FetchPath(ctx, *addr, *host, true)
		if err != nil {
			return err
		}
		return enc.Encode(pp)
	}
	st, err := tunnel.FetchStatus(ctx, *addr)
	if err != nil {
		return err
	}
	return enc.Encode(st)
}

// cmdProxy 是 OpenSSH 的 ProxyCommand：stdout 只有 TCP 字节流，日志全部写 stderr（或 --log 文件）。
func cmdProxy(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("proxy", flag.ExitOnError)
	socks := fs.String("socks", "", "经 `pac-node up` 的 SOCKS5 端口")
	httpProxy := fs.String("http-proxy", "", "经 HTTP 代理的 CONNECT（旧版仅中继模式），host:port")
	httpProxyAuthFile := fs.String("http-proxy-auth-file", "", "HTTP 代理的凭据文件，内容是 user:password")
	unixPath := fs.String("unix", "", "连本机的一个 Unix 套接字（仅中继模式下云电脑经反向通道连设备），这时不用给 HOST PORT")
	tc := tsnetFlags(fs)
	logFile := fs.String("log", "", "日志文件（默认 stderr；不带 --socks 时默认写到状态目录的 proxy.log）")
	dialWindow := fs.Duration("dial-window", 20*time.Second, "带 --socks 时：拨不通就在这段时间内重拨")
	fs.Parse(args)
	if *unixPath != "" {
		conn, err := (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "unix", *unixPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s proxy: %s: %v\n", version.CommandName, *unixPath, err)
			return err
		}
		return tunnel.Bridge(conn, os.Stdin, os.Stdout)
	}
	if fs.NArg() != 2 {
		return fmt.Errorf("usage: %s proxy [flags] HOST PORT", version.CommandName)
	}
	target := net.JoinHostPort(fs.Arg(0), fs.Arg(1))
	logw := io.Writer(os.Stderr)
	if *logFile == "" && *socks == "" && *httpProxy == "" && tc.StateDir != "" {
		*logFile = filepath.Join(tc.StateDir, "proxy.log")
	}
	if *logFile != "" {
		os.MkdirAll(filepath.Dir(*logFile), 0o700)
		if f, err := os.OpenFile(*logFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
			defer f.Close()
			logw = f
		}
	}
	logger := log.New(logw, "proxy: ", log.LstdFlags)
	log.SetOutput(logw)

	var conn net.Conn
	var err error
	dctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	if *httpProxy != "" {
		auth := ""
		if *httpProxyAuthFile != "" {
			b, rerr := os.ReadFile(*httpProxyAuthFile)
			if rerr != nil {
				return rerr
			}
			auth = strings.TrimSpace(string(b))
		}
		conn, err = tunnel.DialHTTPConnect(dctx, *httpProxy, auth, target)
	} else if *socks != "" {
		conn, err = tunnel.DialRetry(dctx, *dialWindow, func(ctx context.Context) (net.Conn, error) {
			return tunnel.DialSOCKS(ctx, *socks, target)
		})
	} else {
		if tc.StateDir == "" {
			return errors.New("proxy needs --socks or --state-dir")
		}
		if tc.Hostname == "" {
			h, _ := os.Hostname()
			tc.Hostname = strings.ToLower(strings.SplitN(h, ".", 2)[0])
		}
		var n *tunnel.Node
		n, err = tunnel.StartNode(dctx, *tc, logger.Printf)
		if err != nil {
			fmt.Fprintln(os.Stderr, version.CommandName+" proxy:", err)
			return err
		}
		defer n.Close()
		conn, err = n.Dial(dctx, "tcp", target)
	}
	if err != nil {
		logger.Printf("dial %s: %v", target, err)
		fmt.Fprintf(os.Stderr, "%s proxy: dial %s: %v\n", version.CommandName, target, err)
		return err
	}
	logger.Printf("connected to %s", target)
	return tunnel.Bridge(conn, os.Stdin, os.Stdout)
}

func cmdCloud(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("cloud", flag.ExitOnError)
	tc := tsnetFlags(fs)
	target := fs.String("ssh-target", "127.0.0.1:22", "本机 sshd")
	port := fs.String("listen-port", "22", "私网上监听的端口")
	statusAddr := fs.String("status", "", "本机状态端点（可选）")
	socks := fs.String("socks", "", "本机 SOCKS5 端口（可选，只能是回环地址）：云电脑经它连本账户设备开放的端口")
	fs.Parse(args)
	if *socks != "" {
		if err := mustLoopback(*socks); err != nil {
			return err
		}
	}
	return cloud.Run(ctx, cloud.Options{Tsnet: *tc, SSHTarget: *target, ListenPort: *port, StatusAddr: *statusAddr, SOCKSAddr: *socks, Logf: log.Printf})
}

// ---------------------------------------------------------------- device

func cmdDevice(ctx context.Context, args []string) error {
	if len(args) > 0 && args[0] == "init" {
		return cmdDeviceInit(args[1:])
	}
	if len(args) > 0 && args[0] == "run" {
		args = args[1:]
	}
	fs := flag.NewFlagSet("device", flag.ExitOnError)
	cfgPath := fs.String("config", channel.DefaultConfigPath(), "配置文件")
	controlAddr := fs.String("control", "127.0.0.1:1057", "本机控制端点（App 菜单栏用，令牌在状态目录的 control.token），空为不开")
	confirmDialog := fs.Bool("confirm-dialog", false, "放宽授权的请求到达时在本机弹窗确认（macOS osascript、Linux zenity）")
	fs.Parse(args)
	cfg, err := channel.LoadConfig(*cfgPath)
	if err != nil {
		return err
	}
	if err := cfg.Validate(); err != nil {
		return err
	}
	signer, err := channel.LoadSSHSigner(cfg.SSHKey)
	if err != nil {
		return fmt.Errorf("ssh key: %w", err)
	}
	signKey, err := channel.LoadSigningKey(cfg.SigningKey)
	if err != nil {
		return fmt.Errorf("signing key: %w", err)
	}
	if err := os.MkdirAll(cfg.StateDir, 0o700); err != nil {
		return err
	}
	results, err := channel.OpenResultCache(cfg.StateDir)
	if err != nil {
		return err
	}
	dialer, err := tunnel.NewDialer(ctx, cfg.Route, log.Printf)
	if err != nil {
		return err
	}
	defer dialer.Close()
	store := grants.NewStore(cfg.GrantsFile)
	log.Printf("device: %s (%s) -> %s@%s:%d via %s; grants %s", cfg.Name, cfg.DeviceID, cfg.Cloud.User, cfg.Cloud.Host, cfg.Cloud.Port, cfg.Route.Type, store.Path())
	var cl *channel.Client
	onPending := func(p grants.Pending) {
		log.Printf("grants: waiting for local confirmation %s: %s (pac-node grants confirm %s)", p.ID, p.Summary, p.ID)
		if *confirmDialog {
			go func() {
				if askLocally(ctx, cfg.Name, p) {
					if _, err := cl.ConfirmPending(p.ID); err != nil {
						log.Printf("grants: confirm %s: %v", p.ID, err)
					}
				} else if err := cl.RejectPending(p.ID); err != nil {
					log.Printf("grants: reject %s: %v", p.ID, err)
				}
			}()
		}
	}
	cl, err = channel.New(channel.Options{
		Config: cfg, SSHSigner: signer, SigningKey: signKey, Grants: store, OnPending: onPending,
		Usage: grants.NewUsageLog(cfg.StateDir), Results: results, Dialer: dialer, Logf: log.Printf,
		OnState: func(s string, err error) {
			// App 读 stderr 上这一行来显示状态。
			if err != nil {
				log.Printf("state=%s err=%q", s, err.Error())
			} else {
				log.Printf("state=%s", s)
			}
		},
	})
	if err != nil {
		return err
	}
	if *controlAddr != "" {
		if err := mustLoopback(*controlAddr); err != nil {
			return err
		}
		tok, err := channel.EnsureControlToken(cfg.StateDir)
		if err != nil {
			return err
		}
		ln, err := net.Listen("tcp", *controlAddr)
		if err != nil {
			return fmt.Errorf("control endpoint: %w", err)
		}
		hs := &http.Server{Handler: cl.ControlHandler(tok), ReadHeaderTimeout: 5 * time.Second}
		go hs.Serve(ln)
		defer hs.Close()
		log.Printf("device: control endpoint on %s (token in %s)", ln.Addr(), channel.ControlTokenPath(cfg.StateDir))
	}
	return cl.Run(ctx)
}

func cmdDeviceInit(args []string) error {
	fs := flag.NewFlagSet("device init", flag.ExitOnError)
	cfgPath := fs.String("config", channel.DefaultConfigPath(), "配置文件")
	name := fs.String("name", "", "设备名（默认主机名）")
	id := fs.String("device-id", "", "登记后拿到的设备 ID")
	host := fs.String("cloud-host", "", "云电脑地址（tailnet 主机名或 IP）")
	port := fs.Int("cloud-port", 0, "云电脑 SSH 端口（默认 22）")
	hostKey := fs.String("host-key", "", "云电脑的主机公钥（authorized_keys 格式）")
	route := fs.String("route", "", "自动用 tailnet，仅中继用 relay（需先由 join 写入中继配置），旧版兼容 ssh-jump 和 http-connect，direct 仅供测试")
	socks := fs.String("socks", "", "tailnet 路由：`pac-node up` 的 SOCKS5 地址")
	status := fs.String("status", "", "tailnet 路由：`pac-node up` 的状态端点")
	proxy := fs.String("proxy", "", "http-connect 路由：代理地址")
	grantsFile := fs.String("grants", "", "授权文件（默认按系统）")
	force := fs.Bool("force-keys", false, "重新生成密钥（需要重新登记）")
	fs.Parse(args)

	path := grants.ExpandHome(*cfgPath)
	cfg := &channel.Config{}
	if b, err := os.ReadFile(path); err == nil {
		if err := json.Unmarshal(b, cfg); err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
	} else {
		h, _ := os.Hostname()
		cfg.Name = strings.SplitN(h, ".", 2)[0]
		cfg.StateDir = "state"
		cfg.SSHKey = "device_ssh_key"
		cfg.SigningKey = "signing_key"
		cfg.Route = tunnel.Route{Type: "tailnet", Socks: "127.0.0.1:1055", Status: "127.0.0.1:1056"}
		cfg.Cloud = channel.Cloud{Port: 22, User: "pac", Channel: "127.0.0.1:3774"}
	}
	set := func(dst *string, v string) {
		if v != "" {
			*dst = v
		}
	}
	set(&cfg.Name, *name)
	set(&cfg.DeviceID, *id)
	set(&cfg.Cloud.Host, *host)
	set(&cfg.Cloud.HostKey, strings.TrimSpace(*hostKey))
	set(&cfg.Route.Type, *route)
	set(&cfg.Route.Socks, *socks)
	set(&cfg.Route.Status, *status)
	set(&cfg.Route.Proxy, *proxy)
	set(&cfg.GrantsFile, *grantsFile)
	if *port != 0 {
		cfg.Cloud.Port = *port
	}
	dir := filepath.Dir(path)
	keyDir := dir
	if filepath.IsAbs(cfg.SSHKey) {
		keyDir = filepath.Dir(cfg.SSHKey)
	}
	sshKey, signKey, err := channel.GenerateKeys(keyDir, *force)
	if err != nil {
		return err
	}
	if keyDir == dir {
		cfg.SSHKey, cfg.SigningKey = filepath.Base(sshKey), filepath.Base(signKey)
	}
	if err := channel.SaveConfig(path, cfg); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "wrote %s\n", path)
	return printKeys(path, true)
}

func cmdKeys(args []string) error {
	fs := flag.NewFlagSet("keys", flag.ExitOnError)
	cfgPath := fs.String("config", channel.DefaultConfigPath(), "配置文件")
	asJSON := fs.Bool("json", false, "输出 POST /pac/nodes/register 的请求体")
	fs.Parse(args)
	return printKeys(*cfgPath, *asJSON)
}

func printKeys(cfgPath string, asJSON bool) error {
	cfg, err := channel.LoadConfig(cfgPath)
	if err != nil {
		return err
	}
	sshPub, signPub, err := channel.PublicKeys(cfg)
	if err != nil {
		return err
	}
	if asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(map[string]string{"name": cfg.Name, "os": runtime.GOOS, "sshPublicKey": sshPub, "signingPublicKey": signPub})
	}
	fmt.Printf("ssh_public_key:     %s\nsigning_public_key: %s\n", sshPub, signPub)
	return nil
}

// ---------------------------------------------------------------- grants

func cmdGrants(args []string) error {
	fs := flag.NewFlagSet("grants", flag.ExitOnError)
	file := fs.String("file", "", "授权文件（默认 "+grants.DefaultPath()+"）")
	mode := fs.String("mode", "ro", "add-root 的模式：ro | rw")
	fs.Parse(args)
	rest := fs.Args()
	// 允许把 --mode 写在 PATH 后面
	if len(rest) >= 3 && rest[0] == "add-root" {
		sub := flag.NewFlagSet("add-root", flag.ExitOnError)
		m := sub.String("mode", *mode, "")
		sub.Parse(rest[2:])
		*mode = *m
		rest = rest[:2]
	}
	store := grants.NewStore(*file)
	if len(rest) == 0 || rest[0] == "show" {
		g, err := store.Load()
		if err != nil {
			return err
		}
		b, _ := json.MarshalIndent(g, "", "  ")
		fmt.Printf("# %s\n%s\n", store.Path(), b)
		fmt.Printf("# offered: %s\n", strings.Join(caps.Offered(g), ", "))
		if p := grants.NewPendingStore(store).List(); len(p) > 0 {
			fmt.Printf("# waiting for local confirmation: %d (pac-node grants pending)\n", len(p))
		}
		return nil
	}
	pending := grants.NewPendingStore(store)
	switch rest[0] {
	case "pending":
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		list := pending.List()
		if list == nil {
			list = []grants.Pending{}
		}
		return enc.Encode(list)
	case "confirm":
		// 在本机执行就是本机确认。正在运行的 pac-node device 一秒内发现授权变化并通知云电脑。
		if len(rest) < 2 {
			return errors.New("grants confirm: missing ID")
		}
		g, p, err := grants.Confirm(store, pending, rest[1])
		if err != nil {
			return err
		}
		fmt.Printf("confirmed %s (%s); grants version %d; offered: %s\n", p.ID, p.Summary, g.Version, strings.Join(caps.Offered(g), ", "))
		return nil
	case "reject":
		if len(rest) < 2 {
			return errors.New("grants reject: missing ID")
		}
		if _, ok, err := pending.Take(rest[1]); err != nil || !ok {
			return fmt.Errorf("no pending request %q", rest[1])
		}
		fmt.Printf("rejected %s\n", rest[1])
		return nil
	}
	need := func(n int) error {
		if len(rest) < n+1 {
			return fmt.Errorf("grants %s: missing argument", rest[0])
		}
		return nil
	}
	var fn func(g *grants.Grants) error
	switch rest[0] {
	case "allow", "deny":
		if err := need(1); err != nil {
			return err
		}
		allow := rest[0] == "allow"
		fn = func(g *grants.Grants) error {
			for _, c := range rest[1:] {
				if err := grants.SetAllow(g, c, allow); err != nil {
					return err
				}
			}
			return nil
		}
	case "add-root":
		if err := need(1); err != nil {
			return err
		}
		fn = func(g *grants.Grants) error { return grants.AddRoot(g, rest[1], *mode) }
	case "remove-root":
		if err := need(1); err != nil {
			return err
		}
		fn = func(g *grants.Grants) error { return grants.RemoveRoot(g, rest[1]) }
	case "set-workdir":
		if err := need(1); err != nil {
			return err
		}
		fn = func(g *grants.Grants) error { return grants.SetWorkdir(g, rest[1]) }
	case "deny-cmd":
		if err := need(1); err != nil {
			return err
		}
		fn = func(g *grants.Grants) error {
			g.Grants.Exec.Deny = append(g.Grants.Exec.Deny, rest[1:]...)
			return nil
		}
	case "by-bot":
		if err := need(1); err != nil {
			return err
		}
		fn = func(g *grants.Grants) error {
			if g.ByBot == nil {
				g.ByBot = map[string][]string{}
			}
			if len(rest) == 2 {
				delete(g.ByBot, rest[1])
			} else {
				g.ByBot[rest[1]] = rest[2:]
			}
			return nil
		}
	case "note":
		fn = func(g *grants.Grants) error { g.RoleNote = strings.Join(rest[1:], " "); return nil }
	case "pause", "resume":
		paused := rest[0] == "pause"
		fn = func(g *grants.Grants) error { g.Paused = paused; return nil }
	case "add-port", "remove-port":
		if err := need(1); err != nil {
			return err
		}
		port, perr := strconv.Atoi(rest[1])
		if perr != nil {
			return fmt.Errorf("port: %w", perr)
		}
		op := grants.Op{Op: rest[0], Port: port}
		fn = func(g *grants.Grants) error {
			if op.Op == "add-port" {
				g.Grants.Forward.Allow = true
			}
			return op.Apply(g)
		}
	default:
		return fmt.Errorf("unknown grants command %q", rest[0])
	}
	old, err := store.Load()
	if err != nil {
		return err
	}
	g, err := store.Update(fn)
	if err != nil {
		return err
	}
	// 在本机执行 CLI 就算本机确认；放宽时提示一句。正在运行的 `pac-node device` 会在一秒内发现变化并通知云电脑。
	if grants.Widens(old, g) {
		fmt.Fprintln(os.Stderr, "confirmed locally: grants widened")
	}
	fmt.Printf("grants version %d; offered: %s\n", g.Version, strings.Join(caps.Offered(g), ", "))
	return nil
}

func cmdCaps() error {
	for _, n := range caps.Names() {
		h, _ := caps.Get(n)
		key, _ := grants.KeyFor(n)
		fmt.Printf("%-16s grant=%-10s supported=%v\n", n, key, h.Supported())
	}
	return nil
}

// cmdTry 在本机按授权执行一次能力，打印结果；有产物时打印文件路径。不连云电脑。
func cmdTry(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("try", flag.ExitOnError)
	file := fs.String("grants", "", "授权文件")
	stateDir := fs.String("state-dir", os.TempDir(), "产物（照片）放在这里的 outputs/ 下")
	fs.Parse(args)
	if fs.NArg() < 1 {
		return errors.New("usage: pac-node try CAP [ARGS_JSON]")
	}
	capName, argJSON := fs.Arg(0), "{}"
	if fs.NArg() > 1 {
		argJSON = fs.Arg(1)
	}
	g, err := grants.NewStore(*file).Load()
	if err != nil {
		return err
	}
	if err := g.Check(capName, ""); err != nil {
		return err
	}
	h, ok := caps.Get(capName)
	if !ok || !h.Supported() {
		return fmt.Errorf("%s is not available on this device", capName)
	}
	out, err := h.Run(ctx, &caps.Call{
		ID: fmt.Sprintf("try-%d", time.Now().UnixNano()), Cap: capName, Args: json.RawMessage(argJSON),
		Grants: g, StateDir: *stateDir, Streams: localStreams{},
		StreamID: func(_ context.Context, s string) string { return "local." + s },
	})
	if err != nil {
		return err
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	enc.Encode(out.Result)
	if out.Output != nil {
		fmt.Printf("output: %s\n", out.Output.Path)
	}
	return nil
}

// localStreams 让 try 的 file.write 从 stdin 读内容。
type localStreams struct{}

func (localStreams) Download(_ context.Context, _ string, w io.Writer) (int64, string, error) {
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(w, h), os.Stdin)
	return n, hex.EncodeToString(h.Sum(nil)), err
}
