package main

// 没有 App 的设备（ARCHITECTURE 01 · 1.5「设备节点」的无界面安装）：
//
//	pac-node install --code 安装码     登记到账户、装成开机自启并启动
//	pac-node run     [--dir DIR]       服务跑的就是这一条：设备节点，加上和账户的同步
//	pac-node cloud-control on|off      「允许云电脑控制这台设备」
//	pac-node uninstall                 注销、停服务、删文件
//
// 安装码在 App 里生成，一次性。登记后这台设备有一份只属于它自己的凭证（account.json），
// 只能用来公布自己的 SSH 信息、取回哪些云电脑可以进来；拿不到账户的任何别的东西。

import (
	"context"
	"crypto/rand"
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
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
	"github.com/wuzihuang/pac/pac-node/internal/update"
)

// nodeAccount 是 account.json：这台设备在账户里是谁，以及它自己的凭证。
type nodeAccount struct {
	ControlPlane string `json:"controlPlane"`
	DeviceID     string `json:"deviceId"`
	InstallID    string `json:"installId"`
	Token        string `json:"token"`
	Name         string `json:"name"`
	Hostname     string `json:"hostname"`
	ControlURL   string `json:"controlUrl"`
	// CloudControl 是「允许云电脑控制这台设备」。
	CloudControl bool   `json:"cloudControl"`
	Socks        string `json:"socks"`
	Status       string `json:"status"`
	// Local identifier for the installed generation, distinct from the stable device identity.
	Generation     string `json:"generation,omitempty"`
	MachineID      string `json:"machineId,omitempty"`
	EnrollmentID   string `json:"enrollmentId,omitempty"`
	AuthKeyExpires string `json:"authKeyExpires,omitempty"`
	// Proxy 是安装时系统设的 HTTP 代理；直接连不上控制面时经它再试。私网的连接从不走代理。
	Proxy string `json:"proxy,omitempty"`
	// ServiceMode 记录安装方式："system"（开机无需登录桌面自启）或 "user"（登录自启）。
	ServiceMode string `json:"serviceMode,omitempty"`
	// User 和 Home 记录设备归属的本机用户与家目录（sudo 或 Windows 系统服务安装时保留原用户信息）。
	User string `json:"user,omitempty"`
	Home string `json:"home,omitempty"`
}

// serviceConfig 描述后台服务的安装方式与运行身份。
type serviceConfig struct {
	System         bool
	ExplicitSystem bool
	Background     bool
	User           string
	Group          string
	UID            int
	GID            int
	Home           string
}

func envBool(name string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(name))) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

var errDeviceGone = errors.New("this device is no longer in the account")
var errDifferentMachine = errors.New("本机标识与原登记不匹配，已保留原设备。若迁移了用户目录，请在新机器使用新版 pac-node uninstall --local-only 只清理本机，再重新安装")

func defaultNodeDir() string {
	if runtime.GOOS != "windows" && os.Geteuid() == 0 {
		if su := strings.TrimSpace(os.Getenv("SUDO_USER")); su != "" && su != "root" {
			if u, err := user.Lookup(su); err == nil && u.HomeDir != "" {
				return filepath.Join(u.HomeDir, ".pac", "node")
			}
		}
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		home = "."
	}
	return filepath.Join(home, ".pac", "node")
}

func resolveServiceConfig(explicitSystem bool, explicitUser string) (serviceConfig, error) {
	explicit := explicitSystem || envBool("PAC_SYSTEM")
	if runtime.GOOS == "windows" {
		home, _ := os.UserHomeDir()
		return serviceConfig{
			System:         explicit,
			ExplicitSystem: explicit,
			User:           loginName(),
			UID:            -1,
			GID:            -1,
			Home:           home,
		}, nil
	}
	cfg := serviceConfig{
		System:         explicit || os.Geteuid() == 0,
		ExplicitSystem: explicit,
		UID:            os.Getuid(),
		GID:            os.Getgid(),
	}
	wantUser := strings.TrimSpace(explicitUser)
	if wantUser == "" && os.Geteuid() == 0 {
		if su := strings.TrimSpace(os.Getenv("SUDO_USER")); su != "" && su != "root" {
			wantUser = su
		}
	}
	var u *user.User
	if wantUser != "" {
		looked, err := user.Lookup(wantUser)
		if err != nil {
			return cfg, fmt.Errorf("找不到本机用户 %q：%w", wantUser, err)
		}
		u = looked
	} else if cur, err := user.Current(); err == nil {
		u = cur
	}
	if u != nil {
		cfg.User = u.Username
		if uid, err := strconv.Atoi(u.Uid); err == nil {
			cfg.UID = uid
		}
		if gid, err := strconv.Atoi(u.Gid); err == nil {
			cfg.GID = gid
		}
		cfg.Home = u.HomeDir
		if g, err := user.LookupGroupId(u.Gid); err == nil {
			cfg.Group = g.Name
		}
	}
	if cfg.User == "" {
		cfg.User = loginName()
	}
	if cfg.Home == "" {
		cfg.Home, _ = os.UserHomeDir()
	}
	return cfg, nil
}

func serviceConfigFromAccount(acct *nodeAccount) serviceConfig {
	cfg := serviceConfig{UID: os.Getuid(), GID: os.Getgid()}
	cfg.Home, _ = os.UserHomeDir()
	cfg.User = loginName()
	if acct == nil {
		return cfg
	}
	cfg.System = acct.ServiceMode == "system"
	if acct.User != "" {
		cfg.User = acct.User
		if runtime.GOOS != "windows" {
			if u, err := user.Lookup(acct.User); err == nil {
				if uid, err := strconv.Atoi(u.Uid); err == nil {
					cfg.UID = uid
				}
				if gid, err := strconv.Atoi(u.Gid); err == nil {
					cfg.GID = gid
				}
				if u.HomeDir != "" {
					cfg.Home = u.HomeDir
				}
				if g, err := user.LookupGroupId(u.Gid); err == nil {
					cfg.Group = g.Name
				}
			}
		}
	}
	if acct.Home != "" {
		cfg.Home = acct.Home
	}
	return cfg
}

// chownInstallDir 在 sudo 安装且服务以普通用户运行时，把目录及生成的文件交给该用户，
// 让节点进程和后续无 sudo 的 pac-node update / cloud-control 都能正常读写。
func chownInstallDir(dir string, cfg serviceConfig) {
	if runtime.GOOS == "windows" || os.Geteuid() != 0 || cfg.UID <= 0 {
		return
	}
	if cfg.Home != "" && filepath.Clean(filepath.Dir(dir)) == filepath.Clean(filepath.Join(cfg.Home, ".pac")) {
		_ = os.Chown(filepath.Dir(dir), cfg.UID, cfg.GID)
	}
	_ = filepath.WalkDir(dir, func(p string, _ os.DirEntry, err error) error {
		if err == nil {
			_ = os.Lchown(p, cfg.UID, cfg.GID)
		}
		return nil
	})
}

func exeName() string {
	if runtime.GOOS == "windows" {
		return "pac-node.exe"
	}
	return "pac-node"
}

func nodeProgram(dir string) string { return filepath.Join(dir, "bin", exeName()) }

func loadAccount(dir string) (*nodeAccount, error) {
	b, err := os.ReadFile(filepath.Join(dir, "account.json"))
	if err != nil {
		return nil, err
	}
	var a nodeAccount
	if err := json.Unmarshal(b, &a); err != nil {
		return nil, fmt.Errorf("account.json: %w", err)
	}
	if a.DeviceID == "" || a.Token == "" || a.InstallID == "" || a.ControlPlane == "" {
		return nil, errors.New("account.json: incomplete")
	}
	return &a, nil
}

func saveAccount(dir string, a *nodeAccount) error {
	b, _ := json.MarshalIndent(a, "", "  ")
	return writeFileAtomic(filepath.Join(dir, "account.json"), append(b, '\n'), 0o600)
}

func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, mode); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func freeLoopbackAddr() (string, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	defer ln.Close()
	return ln.Addr().String(), nil
}

// loginName 是经 SSH 进来的命令以谁的身份运行：跑 pac-node 的这个用户。
func loginName() string {
	name := ""
	if u, err := user.Current(); err == nil {
		name = u.Username
	}
	if i := strings.LastIndexAny(name, `\/`); i >= 0 {
		name = name[i+1:]
	}
	if name == "" {
		name = envOr("USER", envOr("USERNAME", "user"))
	}
	return name
}

var (
	darwinHardwareID  = regexp.MustCompile(`"IOPlatformUUID"\s*=\s*"([^"]+)"`)
	windowsHardwareID = regexp.MustCompile(`MachineGuid\s+REG_SZ\s+(\S+)`)
	linuxHardwareID   = regexp.MustCompile(`^\s*([A-Za-z0-9-]{16,})\s*$`)
	zeroHardwareID    = regexp.MustCompile(`^[0-]+$`)
)

// parseHardwareID 和 App 的 machineId.ts 取同一个值，这样同一台机器先后用 App 和 pac-node 登记，账户里还是一台设备。
func parseHardwareID(goos, output string) string {
	re := linuxHardwareID
	switch goos {
	case "darwin":
		re = darwinHardwareID
	case "windows":
		re = windowsHardwareID
	}
	m := re.FindStringSubmatch(output)
	if m == nil {
		return ""
	}
	id := strings.ToLower(strings.TrimSpace(m[1]))
	if id == "" || zeroHardwareID.MatchString(id) {
		return ""
	}
	return id
}

func machineIDFor(hardwareID, userName string) string {
	sum := sha256.Sum256([]byte("pac-device-node:v1\n" + hardwareID + "\n" + userName))
	return hex.EncodeToString(sum[:])
}

// machineID 是「这台机器、这个系统用户」的哈希；硬件标识本身不出设备。取不到时返回空。
func machineID(ctx context.Context, userName string) string {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var out []byte
	switch runtime.GOOS {
	case "darwin":
		out, _ = exec.CommandContext(ctx, "/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice").Output()
	case "windows":
		out, _ = exec.CommandContext(ctx, "reg.exe", "query", `HKLM\SOFTWARE\Microsoft\Cryptography`, "/v", "MachineGuid").Output()
	default:
		if out, _ = os.ReadFile("/etc/machine-id"); len(out) == 0 {
			out, _ = os.ReadFile("/var/lib/dbus/machine-id")
		}
	}
	id := parseHardwareID(runtime.GOOS, string(out))
	if id == "" {
		return ""
	}
	if userName == "" {
		userName = loginName()
	}
	return machineIDFor(id, userName)
}

// computerName 是设备在账户里显示的名字。
func computerName(ctx context.Context) string {
	if runtime.GOOS == "darwin" {
		c, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if out, err := exec.CommandContext(c, "/usr/sbin/scutil", "--get", "ComputerName").Output(); err == nil {
			if name := strings.TrimSpace(string(out)); name != "" {
				return name
			}
		}
	}
	h, _ := os.Hostname()
	if h = strings.SplitN(h, ".", 2)[0]; h != "" {
		return h
	}
	return "PAC device"
}

func installProxy() string {
	for _, name := range []string{"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"} {
		v := strings.TrimSpace(os.Getenv(name))
		if u, err := url.Parse(v); err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" {
			return v
		}
	}
	return ""
}

// ---------------------------------------------------------------- 控制面

type apiError struct {
	Status int
	Code   string
	Msg    string
}

func (e *apiError) Error() string { return fmt.Sprintf("%d %s", e.Status, e.Msg) }

// controlPlanePost 先直接连，连不上（不是被拒绝）再经安装时记下的代理试一次。
func controlPlanePost(ctx context.Context, base, path, bearer, proxy string, body, out any) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	routes := []func(*http.Request) (*url.URL, error){func(*http.Request) (*url.URL, error) { return nil, nil }}
	if u, perr := url.Parse(proxy); proxy != "" && perr == nil {
		routes = append(routes, http.ProxyURL(u))
	}
	var last error
	for _, route := range routes {
		last = postOnce(ctx, &http.Client{Timeout: 40 * time.Second, Transport: &http.Transport{Proxy: route, TLSHandshakeTimeout: 15 * time.Second}}, strings.TrimRight(base, "/")+path, bearer, payload, out)
		var api *apiError
		if last == nil || errors.As(last, &api) {
			return last
		}
	}
	return last
}

func postOnce(ctx context.Context, client *http.Client, target, bearer string, payload []byte, out any) error {
	defer client.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, strings.NewReader(string(payload)))
	if err != nil {
		return err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("user-agent", "pac-node")
	if bearer != "" {
		req.Header.Set("authorization", "Bearer "+bearer)
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
			Code  string `json:"code"`
		}
		json.Unmarshal(b, &e)
		if e.Error == "" {
			e.Error = strings.TrimSpace(string(b))
			if len(e.Error) > 200 {
				e.Error = e.Error[:200]
			}
		}
		return &apiError{Status: resp.StatusCode, Code: e.Code, Msg: e.Error}
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(b, out)
}

type tailnetGrant struct {
	ControlURL     string `json:"controlUrl"`
	AuthKey        string `json:"authKey"`
	AuthKeyExpires string `json:"authKeyExpires"`
	Hostname       string `json:"hostname"`
}

type cloudKey struct {
	Hostname  string `json:"hostname"`
	Label     string `json:"label"`
	Tag       string `json:"tag"`
	PublicKey string `json:"publicKey"`
	// Via 是它从哪条路来：空或 tailnet 是私网，gateway 是隐私网关。
	Via string `json:"via,omitempty"`
}

type syncReply struct {
	Keys []cloudKey `json:"keys"`
	// Gateways 是开了隐私网关的云电脑：这台设备自己经跳板连过去，让它们进来。
	Gateways []gatewayTarget `json:"gateways"`
	Tailnet  *tailnetGrant   `json:"tailnet"`
	// Node 是自动更新要的：发布的版本、最低版本和灰度比例（老的控制面不给）。
	Node *update.Offer `json:"node"`
	// Network 是账户现在的网络（Headscale 或控制面自己的 /api/net）。和节点入网的不一样，就重新入网。
	Network *struct {
		ControlURL string `json:"controlUrl"`
	} `json:"network"`
}

// syncAccount 公布这台设备的 SSH 信息，取回可以进来的云电脑；rejoin 时再要一张入网凭证。
func syncAccount(ctx context.Context, dir string, a *nodeAccount, rejoin bool) (*syncReply, error) {
	pub, err := os.ReadFile(filepath.Join(dir, "ssh_host_ed25519_key.pub"))
	if err != nil {
		return nil, err
	}
	sshUser := loginName()
	if runtime.GOOS != "windows" && a.User != "" {
		sshUser = a.User
	}
	// followsNetwork：账户换网络时这个节点自己重新入网（accountLoop），控制面等账户的设备都会了才换。
	body := map[string]any{"deviceId": a.DeviceID, "installId": a.InstallID, "hostKey": strings.TrimSpace(string(pub)), "user": sshUser, "enabled": a.CloudControl, "followsNetwork": true}
	if runtime.GOOS == "linux" {
		body["machineId"] = machineID(ctx, a.User)
	}
	if !rejoin && a.EnrollmentID != "" {
		body["enrollmentId"] = a.EnrollmentID
	}
	// 通道密钥：云电脑上只许它开反向套接字。没有它，开了隐私网关的云电脑进不来。
	if _, gatewayPub, err := sshd.LoadOrCreateHostKey(filepath.Join(dir, "gateway_ed25519_key")); err == nil {
		body["gatewayKey"] = gatewayPub
	}
	if rejoin {
		body["rejoin"] = true
	}
	var reply syncReply
	err = controlPlanePost(ctx, a.ControlPlane, "/api/devices/node/sync", a.Token, a.Proxy, body, &reply)
	var api *apiError
	if errors.As(err, &api) && api.Status == http.StatusUnauthorized {
		return nil, errDeviceGone
	}
	if api != nil && api.Code == "device_machine_mismatch" {
		return nil, errDifferentMachine
	}
	if err != nil {
		return nil, err
	}
	return &reply, nil
}

// sshFileBody 是 ssh.json：开关，和可以进来的云电脑。
func sshFileBody(enabled bool, keys []cloudKey) []byte {
	authorized := make([]sshd.Authorized, 0, len(keys))
	for _, k := range keys {
		if strings.HasPrefix(k.Tag, "tag:cc-") && k.PublicKey != "" {
			entry := sshd.Authorized{Tag: k.Tag, PublicKey: k.PublicKey, Name: k.Hostname}
			if k.Via == sshd.ViaGateway {
				entry.Via = sshd.ViaGateway
			}
			authorized = append(authorized, entry)
		}
	}
	b, _ := json.MarshalIndent(sshd.Config{Enabled: enabled, Authorized: authorized}, "", "  ")
	return append(b, '\n')
}

func writeSSHFile(dir string, enabled bool, keys []cloudKey) error {
	path := filepath.Join(dir, "ssh.json")
	next := sshFileBody(enabled, keys)
	if old, err := os.ReadFile(path); err == nil && string(old) == string(next) {
		return nil
	}
	return writeFileAtomic(path, next, 0o600)
}

// savedCloudKeys 读回 ssh.json 里的名单：账户问不到时，开关照样要能立刻生效。
func savedCloudKeys(dir string) []cloudKey {
	c, err := sshd.LoadConfig(filepath.Join(dir, "ssh.json"))
	if err != nil {
		return nil
	}
	keys := make([]cloudKey, 0, len(c.Authorized))
	for _, a := range c.Authorized {
		keys = append(keys, cloudKey{Hostname: a.Name, Tag: a.Tag, PublicKey: a.PublicKey, Via: a.Via})
	}
	return keys
}

// ---------------------------------------------------------------- install

func cmdInstall(ctx context.Context, args []string) error {
	switch runtime.GOOS {
	case "darwin":
		return errors.New("Mac 请安装 PAC：" + defaultControlPlane + "/download/mac")
	case "windows":
		return errors.New("Windows 请安装 PAC：" + defaultControlPlane + "/download/windows")
	}
	return installDevice(ctx, args, nodeServices{stopForInstall, installService, waitForInstalledNode})
}

type nodeServices struct {
	stop  func(string, serviceConfig) error
	start func(string, serviceConfig) (string, error)
	ready func(context.Context, string, *nodeAccount) error
}

func checkInstallAccount(dir, origin string, cfg serviceConfig) (*nodeAccount, error) {
	old, err := loadAccount(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if old.ControlPlane != origin || (old.User != "" && old.User != cfg.User) {
		return nil, errors.New("控制面或运行用户与原安装不匹配，已保留原服务。请先核对安装目录")
	}
	if old.ServiceMode == "system" && !cfg.System {
		return nil, errors.New("重装系统服务需要使用原来的 sudo 和 --system 选项")
	}
	if old.ServiceMode != "system" && cfg.System {
		return nil, errors.New("原来安装的是用户服务。请以原用户运行重装命令，不要使用 sudo 或 --system")
	}
	return old, nil
}

func lockInstallation(dir string) (func(), error) {
	unlock, err := lockNodeFile(filepath.Join(dir, "install.lock"))
	if err != nil {
		return nil, fmt.Errorf("无法独占安装目录，请稍后重试：%w", err)
	}
	return unlock, nil
}

// Create the target user's private directories before creating locks or keys.
// An invalid code must not leave a root-only ~/.pac after a first sudo attempt.
func prepareInstallDir(dir string, cfg serviceConfig) error {
	if runtime.GOOS == "windows" || os.Geteuid() != 0 || cfg.UID <= 0 {
		return nil
	}
	paths := []string{dir}
	if cfg.Home != "" && filepath.Dir(dir) == filepath.Join(cfg.Home, ".pac") {
		paths = []string{filepath.Dir(dir), dir}
	}
	for _, path := range paths {
		if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
			if err := os.MkdirAll(path, 0o700); err != nil {
				return err
			}
			if err := os.Lchown(path, cfg.UID, cfg.GID); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
	}
	return nil
}

func installDevice(ctx context.Context, args []string, services nodeServices) error {
	// Keep the code out of flag usage text and the environment of the background service.
	enroll := os.Getenv("PAC_ENROLL")
	os.Unsetenv("PAC_ENROLL")
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	code := fs.String("code", "", "App 里生成的一次性安装码")
	cp := fs.String("control-plane", envOr("PAC_CONTROL_PLANE", defaultControlPlane), "控制面地址")
	name := fs.String("name", os.Getenv("PAC_DEVICE_NAME"), "设备名，默认用电脑名")
	dir := fs.String("dir", "", "安装目录（默认 ~/.pac/node）")
	systemFlag := fs.Bool("system", false, "安装为系统级服务（开机无需登录桌面即可自启，需管理员权限）")
	userFlag := fs.String("user", os.Getenv("PAC_USER"), "系统级服务运行的本机用户名（Unix 默认取 sudo 前的用户）")
	noCloud := fs.Bool("no-cloud-control", false, "关闭云电脑的 SSH 控制权限，重装时省略保留原设置，明确开启用 --no-cloud-control=false")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *code == "" {
		*code = enroll
	}
	if *code == "" && fs.NArg() == 1 {
		*code = fs.Arg(0)
	}
	if !regexp.MustCompile(`^pe_[a-f0-9]{40}$`).MatchString(*code) {
		return errors.New("需要安装码：在 PAC 的「设置 · 设备 · 添加设备」里生成安装命令")
	}
	svcCfg, err := resolveServiceConfig(*systemFlag, *userFlag)
	if err != nil {
		return err
	}
	// 在消耗一次性安装码之前先核对系统服务权限，避免忘了加 sudo 白白作废安装码。
	if err := checkServicePrereq(svcCfg); err != nil {
		return err
	}
	if *dir == "" {
		if svcCfg.Home != "" {
			*dir = filepath.Join(svcCfg.Home, ".pac", "node")
		} else {
			*dir = defaultNodeDir()
		}
	}
	if strings.TrimSpace(*name) == "" {
		*name = computerName(ctx)
	}
	if r := []rune(*name); len(r) > 64 {
		*name = string(r[:64])
	}
	cpURL := strings.TrimRight(*cp, "/")
	checked, err := checkInstallAccount(*dir, cpURL, svcCfg)
	if err != nil {
		return err
	}
	if checked == nil {
		if err := prepareInstallDir(*dir, svcCfg); err != nil {
			return err
		}
	}
	unlock, err := lockInstallation(*dir)
	if err != nil {
		return err
	}
	defer unlock()
	old, err := checkInstallAccount(*dir, cpURL, svcCfg)
	if err != nil {
		return err
	}
	if (checked == nil) != (old == nil) || old != nil && *checked != *old {
		return errors.New("设备登记已更改，请核对后重试")
	}
	hostKey := filepath.Join(*dir, "ssh_host_ed25519_key")
	if _, _, err := sshd.LoadOrCreateHostKey(hostKey); err != nil {
		return err
	}
	if old == nil && runtime.GOOS != "windows" && os.Geteuid() == 0 && svcCfg.UID > 0 {
		for _, file := range []string{hostKey, hostKey + ".pub"} {
			if err := os.Lchown(file, svcCfg.UID, svcCfg.GID); err != nil {
				return err
			}
		}
	}
	acct, joinKey, err := registerInstall(ctx, old, *dir, cpURL, *name, *code, svcCfg)
	if err != nil {
		var api *apiError
		if errors.As(err, &api) {
			if api.Code == "device_gone" {
				return errors.New("原设备凭证已失效。请核对账户和设备，确认后用新版 pac-node uninstall --local-only 清理本机再安装")
			}
			if api.Code == "device_machine_mismatch" {
				return errDifferentMachine
			}
			return errors.New(strings.ReplaceAll(api.Msg, *code, "[hidden]"))
		}
		return fmt.Errorf("无法登记设备：%w", err)
	}
	if old == nil {
		acct.CloudControl = !*noCloud
	} else {
		// Older clients do not take install.lock when changing the SSH setting.
		current, err := loadAccount(*dir)
		if err != nil || *current != *old {
			return errors.New("原设备设置已更改，未替换服务。请核对设置后重新生成安装码")
		}
		fs.Visit(func(f *flag.Flag) {
			if f.Name == "no-cloud-control" {
				acct.CloudControl = !*noCloud
			}
		})
	}
	acct.ServiceMode = "user"
	if svcCfg.System {
		acct.ServiceMode = "system"
	}
	acct.User = svcCfg.User
	acct.Home = svcCfg.Home
	acct.Generation = randomHex(16)
	note, err := services.activate(ctx, *dir, svcCfg, old, acct, joinKey)
	if err != nil {
		return err
	}
	if acct.CloudControl {
		fmt.Println("已允许你账户里直连的云电脑经 SSH 控制这台设备；关闭：pac-node cloud-control off")
	} else {
		fmt.Println("云电脑还不能控制这台设备；打开：pac-node cloud-control on")
	}
	if note != "" {
		fmt.Println(note)
	}
	uninstallHint := nodeProgram(*dir) + " uninstall"
	if svcCfg.System && runtime.GOOS != "windows" {
		uninstallHint = "sudo " + uninstallHint
	}
	fmt.Printf("程序在 %s；卸载：%s\n", nodeProgram(*dir), uninstallHint)
	return nil
}

func hasNetworkState(dir string) bool {
	return fileExists(filepath.Join(dir, "tsnet", "tailscaled.state")) || fileExists(filepath.Join(dir, "tsnet", "pacnet.json"))
}

func grantExpired(expires string) bool {
	deadline, err := time.Parse(time.RFC3339, expires)
	return err != nil || !deadline.After(time.Now().Add(time.Minute))
}

// A reinstall authenticates both the running installation and a new one-time code.
// The original enrollment endpoint rotates the token and deletes the private network node.
func registerInstall(ctx context.Context, old *nodeAccount, dir, origin, name, code string, cfg serviceConfig) (*nodeAccount, string, error) {
	proxy := installProxy()
	body := map[string]any{"code": code}
	id := machineID(ctx, cfg.User)
	if id != "" {
		body["machineId"] = id
	}
	if old != nil {
		if old.MachineID != "" && old.MachineID != id {
			return nil, "", errDifferentMachine
		}
		// The old join key might have been spent just before power loss.
		// A working private network must never be replaced to renew such a key.
		noState := !hasNetworkState(dir)
		needsJoin := noState && (!fileExists(filepath.Join(dir, "authkey")) || grantExpired(old.AuthKeyExpires) || readFailures(dir) > 0)
		if needsJoin {
			body["needsJoinKey"] = true
		}
		if proxy == "" {
			proxy = old.Proxy
		}
		body["installId"] = old.InstallID
		body["deviceId"] = old.DeviceID
		var reply struct {
			DeviceID     string        `json:"deviceId"`
			Hostname     string        `json:"hostname"`
			EnrollmentID string        `json:"enrollmentId"`
			Tailnet      *tailnetGrant `json:"tailnet"`
		}
		if err := controlPlanePost(ctx, origin, "/api/devices/node/reinstall", old.Token, proxy, body, &reply); err != nil {
			return nil, "", err
		}
		if reply.DeviceID != old.DeviceID {
			return nil, "", errors.New("设备登记不匹配，请核对账户")
		}
		next := *old
		next.Proxy = proxy
		next.MachineID = id
		next.EnrollmentID = reply.EnrollmentID
		if reply.Hostname != "" {
			next.Hostname = reply.Hostname
		}
		if needsJoin || noState && reply.Tailnet != nil {
			if reply.Tailnet == nil || reply.Tailnet.AuthKey == "" || reply.Tailnet.ControlURL == "" {
				return nil, "", errors.New("未能取得新的入网凭证，原安装已保留，请稍后重试")
			}
			next.ControlURL = reply.Tailnet.ControlURL
			next.AuthKeyExpires = reply.Tailnet.AuthKeyExpires
			return &next, reply.Tailnet.AuthKey, nil
		}
		return &next, "", nil
	}

	socks, err := freeLoopbackAddr()
	if err != nil {
		return nil, "", err
	}
	status, err := freeLoopbackAddr()
	if err != nil {
		return nil, "", err
	}
	installID := randomHex(16)
	body["installId"], body["name"], body["os"] = installID, name, "linux"
	var reply struct {
		Device struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Hostname string `json:"hostname"`
		} `json:"device"`
		Token        string       `json:"token"`
		EnrollmentID string       `json:"enrollmentId"`
		Tailnet      tailnetGrant `json:"tailnet"`
	}
	fmt.Printf("正在把「%s」登记到你的 PAC 账户…\n", name)
	if err := controlPlanePost(ctx, origin, "/api/devices/enroll", "", proxy, body, &reply); err != nil {
		return nil, "", err
	}
	if reply.Device.ID == "" || reply.Token == "" || reply.Tailnet.AuthKey == "" || reply.Tailnet.ControlURL == "" || reply.Device.Hostname == "" {
		return nil, "", errors.New("账户服务的回应不完整，请重新生成安装码再试")
	}
	return &nodeAccount{
		ControlPlane:   origin,
		MachineID:      id,
		EnrollmentID:   reply.EnrollmentID,
		AuthKeyExpires: reply.Tailnet.AuthKeyExpires,
		DeviceID:       reply.Device.ID,
		InstallID:      installID,
		Token:          reply.Token,
		Name:           reply.Device.Name,
		Hostname:       reply.Device.Hostname,
		ControlURL:     reply.Tailnet.ControlURL,
		Socks:          socks, Status: status, Proxy: proxy,
	}, reply.Tailnet.AuthKey, nil
}

// A background signal only requests shutdown. Hold the node lock through
// replacement so a slow exit or an independently running node cannot race it.
func (services nodeServices) stopAndLock(ctx context.Context, dir string, cfg serviceConfig) (func(), error) {
	if err := services.stop(dir, cfg); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	for {
		unlock, err := lockNodeState(filepath.Join(dir, "tsnet"))
		if !errors.Is(err, errNodeBusy) {
			return unlock, err
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("未能确认原服务已停止：%w", err)
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func (services nodeServices) activate(ctx context.Context, dir string, cfg serviceConfig, old, acct *nodeAccount, joinKey string) (note string, err error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	paths := update.PathsFor(nodeProgram(dir))
	previous := cfg
	previous.Background = fileExists(filepath.Join(dir, "run.pid"))
	if old != nil && previous.Background && !cfg.ExplicitSystem {
		cfg.Background = true
	}
	backup := ""
	keepBackup := false
	if old != nil {
		backup, err = os.MkdirTemp(dir, ".reinstall-")
		if err != nil {
			return "", err
		}
		defer func() {
			if !keepBackup {
				os.RemoveAll(backup)
			}
		}()
	}
	unlock, err := services.stopAndLock(ctx, dir, cfg)
	if err != nil {
		return "", err
	}
	defer func() {
		if unlock != nil {
			unlock()
		}
	}()
	if old != nil {
		current, loadErr := loadAccount(dir)
		if loadErr != nil {
			// The running node may have removed its credentials after revocation.
			return "", loadErr
		}
		// Keep the program, its update state and its local credentials together.
		// None of these backup links may be modified in place during activation.
		files := []string{filepath.Join(dir, "account.json"), filepath.Join(dir, "ssh.json"),
			filepath.Join(dir, "start-failures"), filepath.Join(dir, "authkey"),
			paths.Program, paths.Marker, paths.Prev}
		backedUp := false
		defer func() {
			if err == nil {
				return
			}
			if unlock == nil {
				var stopErr error
				unlock, stopErr = services.stopAndLock(context.Background(), dir, cfg)
				if stopErr != nil {
					keepBackup = true
					err = errors.Join(err, fmt.Errorf("未能停止新服务，原文件备份在 %s：%w", backup, stopErr))
					return
				}
				if _, e := os.Stat(filepath.Join(dir, "account.json")); errors.Is(e, os.ErrNotExist) {
					// Do not recreate credentials removed by leaveLocal.
					err = errors.Join(err, errDeviceGone)
					return
				}
			}
			if backedUp {
				var restoreErr error
				for _, file := range files {
					e := os.Rename(filepath.Join(backup, filepath.Base(file)), file)
					if errors.Is(e, os.ErrNotExist) {
						e = os.Remove(file)
						if errors.Is(e, os.ErrNotExist) {
							e = nil
						}
					}
					restoreErr = errors.Join(restoreErr, e)
				}
				if restoreErr != nil {
					keepBackup = true
					err = errors.Join(err, fmt.Errorf("未能恢复全部文件，原文件备份在 %s：%w", backup, restoreErr))
					return
				}
			}
			unlock()
			unlock = nil
			if _, restoreErr := services.start(dir, previous); restoreErr != nil {
				err = errors.Join(err, fmt.Errorf("恢复原服务失败：%w", restoreErr))
			}
		}()
		if *current != *old {
			return "", errors.New("原设备设置已更改，未替换服务。请核对设置后重新生成安装码")
		}
		for _, file := range files {
			if e := os.Link(file, filepath.Join(backup, filepath.Base(file))); e != nil && (!errors.Is(e, os.ErrNotExist) || filepath.Base(file) == "account.json") {
				return "", e
			}
		}
		backedUp = true
	} else {
		// Only a new registration needs a new network identity.
		if err := os.RemoveAll(filepath.Join(dir, "tsnet")); err != nil {
			return "", err
		}
	}
	if joinKey != "" {
		if err := writeFileAtomic(filepath.Join(dir, "authkey"), []byte(joinKey+"\n"), 0o600); err != nil {
			return "", err
		}
	}
	stale := []string{paths.Marker, paths.Prev}
	if joinKey != "" || hasNetworkState(dir) {
		stale = append(stale, filepath.Join(dir, "start-failures"))
	}
	for _, path := range stale {
		if e := os.Remove(path); e != nil && !errors.Is(e, os.ErrNotExist) {
			return "", e
		}
	}
	if err := saveAccount(dir, acct); err != nil {
		return "", err
	}
	if err := writeSSHFile(dir, acct.CloudControl, nil); err != nil {
		return "", err
	}
	if err := copySelf(paths.Program); err != nil {
		return "", err
	}
	chownInstallDir(dir, cfg)
	fmt.Println("正在安装后台服务并加入你的私网…")
	unlock()
	unlock = nil
	note, err = services.start(dir, cfg)
	if err != nil {
		return "", fmt.Errorf("后台服务没装上：%w", err)
	}
	return note, services.ready(ctx, dir, acct)
}

func installedStatus(ctx context.Context, acct *nodeAccount) (*tunnel.NodeStatus, error) {
	if err := mustLoopback(acct.Status); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+acct.Status+"/status", nil)
	if err != nil {
		return nil, err
	}
	client := &http.Client{
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || acct.Generation == "" || resp.Header.Get("X-PAC-Install") != acct.Generation {
		return nil, errors.New("状态端点尚未切换到新服务")
	}
	var status tunnel.NodeStatus
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&status); err != nil {
		return nil, err
	}
	return &status, nil
}

func waitForInstalledNode(ctx context.Context, dir string, acct *nodeAccount) error {
	ctx, cancel := context.WithTimeout(ctx, 100*time.Second)
	defer cancel()
	for {
		c, stop := context.WithTimeout(ctx, 3*time.Second)
		st, serr := installedStatus(c, acct)
		stop()
		if serr == nil && st.BackendState == "Running" {
			fmt.Printf("\n完成：「%s」已加入你的 PAC 账户（私网名 %s，地址 %s）。\n", acct.Name, st.Hostname, strings.Join(st.IPs, " "))
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("未能确认新服务已连进私网。日志在 %s", filepath.Join(dir, "node.log"))
		case <-time.After(time.Second):
		}
	}
}

// copySelf 把正在运行的这个程序放到安装目录里；服务跑的是那一份。
func copySelf(target string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if a, aerr := filepath.EvalSymlinks(self); aerr == nil {
		if b, berr := filepath.EvalSymlinks(target); berr == nil && a == b {
			return nil
		}
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	in, err := os.Open(self)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.CreateTemp(filepath.Dir(target), ".install-*")
	if err != nil {
		return err
	}
	tmp := out.Name()
	defer os.Remove(tmp)
	if err := out.Chmod(0o755); err != nil {
		out.Close()
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		os.Remove(target)
	}
	return os.Rename(tmp, target)
}

// ---------------------------------------------------------------- run

const startFailureLimit = 3

func readFailures(dir string) int {
	b, _ := os.ReadFile(filepath.Join(dir, "start-failures"))
	n := 0
	fmt.Sscanf(strings.TrimSpace(string(b)), "%d", &n)
	return n
}

func writeFailures(dir string, n int) {
	if n == 0 {
		os.Remove(filepath.Join(dir, "start-failures"))
		return
	}
	writeFileAtomic(filepath.Join(dir, "start-failures"), []byte(fmt.Sprintf("%d\n", n)), 0o600)
}

// rejoin 向账户再要一张入网凭证：节点密钥丢了，或者私网已经不认这个节点。
func rejoin(ctx context.Context, dir string, a *nodeAccount) error {
	reply, err := syncAccount(ctx, dir, a, true)
	if err != nil {
		return err
	}
	if reply.Tailnet == nil || reply.Tailnet.AuthKey == "" {
		return errors.New("the account returned no join key")
	}
	os.RemoveAll(filepath.Join(dir, "tsnet"))
	if reply.Tailnet.ControlURL != "" {
		a.ControlURL = reply.Tailnet.ControlURL
	}
	if reply.Tailnet.Hostname != "" {
		a.Hostname = reply.Tailnet.Hostname
	}
	a.AuthKeyExpires = reply.Tailnet.AuthKeyExpires
	if err := saveAccount(dir, a); err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(dir, "authkey"), []byte(reply.Tailnet.AuthKey+"\n"), 0o600)
}

// networkMoved 是账户现在的网络地址，和节点入网时的一样（或控制面没说）就是空。
func networkMoved(a *nodeAccount, reply *syncReply) string {
	if reply == nil || reply.Network == nil || reply.Network.ControlURL == "" || reply.Network.ControlURL == a.ControlURL {
		return ""
	}
	return reply.Network.ControlURL
}

// leaveLocal 是账户里已经没有这台设备时：停服务、删凭证和节点密钥，程序留着。
func leaveLocal(dir string) {
	acct, _ := loadAccount(dir)
	if acct != nil {
		entries, _ := os.ReadDir(dir)
		for _, entry := range entries {
			target := strings.TrimSuffix(strings.TrimPrefix(entry.Name(), "wake-"), ".json")
			if path, err := sshd.WakeGrantPath(dir, acct.DeviceID, target); err == nil && filepath.Base(path) == entry.Name() {
				os.Remove(path)
			}
		}
	}
	for _, name := range []string{"account.json", "authkey", "ssh.json", "start-failures", "gateway_ed25519_key", "gateway_ed25519_key.pub"} {
		os.Remove(filepath.Join(dir, name))
	}
	os.RemoveAll(filepath.Join(dir, "tsnet"))
	os.RemoveAll(filepath.Join(dir, "gateway"))
	removeService(dir, serviceConfigFromAccount(acct))
}

func cmdRun(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("run", flag.ExitOnError)
	dir := fs.String("dir", defaultNodeDir(), "安装目录")
	asService := fs.Bool("service", false, "由系统服务管理器启动")
	winService := fs.Bool("windows-service", false, "以 Windows 服务模式运行")
	noDirect := fs.Bool("no-direct", false, "不在私网的 3780 端口上接受设备间直连的远程屏幕")
	fs.Parse(args)
	if done, err := superviseRun(ctx, *dir, *winService); done {
		return err
	}
	unlockNode, err := lockNodeState(filepath.Join(*dir, "tsnet"))
	if err != nil {
		return err
	}
	defer unlockNode()
	guardUpdate()
	acct, err := loadAccount(*dir)
	if err != nil {
		// 系统级服务以普通用户运行时，设备从 App 移除后（account.json 已删）无权自删 /Library/LaunchDaemons
		// 或 /etc/systemd/system 下的单元文件：安静等待重装或管理员卸载，避免每几秒重启刷日志。
		if *asService && errors.Is(err, os.ErrNotExist) {
			log.Printf("run: this device is no longer registered; idle until reinstalled or uninstalled")
			acct = waitForAccount(ctx, *dir)
			if acct == nil {
				return nil
			}
		} else {
			return fmt.Errorf("这台设备还没有登记（%v）。先运行 pac-node install --code …", err)
		}
	}
	if runtime.GOOS == "windows" && acct.Home != "" {
		if st, serr := os.Stat(acct.Home); serr == nil && st.IsDir() {
			os.Setenv("HOME", acct.Home)
			os.Setenv("USERPROFILE", acct.Home)
		}
	}
	// 节点的身份：Headscale 上是 tailscaled.state，控制面自己的网络上是 pacnet.json。
	if acct.MachineID != "" && acct.MachineID != machineID(ctx, acct.User) {
		return errDifferentMachine
	}
	_, keyErr := os.Stat(filepath.Join(*dir, "authkey"))
	failures := readFailures(*dir)
	expired := acct.AuthKeyExpires != "" && grantExpired(acct.AuthKeyExpires)
	if (!hasNetworkState(*dir) && (keyErr != nil || expired)) || failures >= startFailureLimit {
		log.Printf("run: asking the account for a new join key (start failures: %d)", failures)
		switch err := rejoin(ctx, *dir, acct); {
		case errors.Is(err, errDifferentMachine):
			return err
		case errors.Is(err, errDeviceGone):
			log.Printf("run: this device was removed from the account; stopping")
			leaveLocal(*dir)
			return nil
		case err != nil:
			log.Printf("run: no new join key: %v", err)
		default:
			failures = 0
		}
	}
	writeFailures(*dir, failures+1)
	upArgs := []string{
		"--state-dir", filepath.Join(*dir, "tsnet"),
		"--control-url", acct.ControlURL,
		"--authkey-file", filepath.Join(*dir, "authkey"),
		"--hostname", acct.Hostname,
		"--socks", acct.Socks,
		"--status", acct.Status,
		"--ssh-file", filepath.Join(*dir, "ssh.json"),
		"--ssh-host-key", filepath.Join(*dir, "ssh_host_ed25519_key"),
		"--ssh-log", filepath.Join(*dir, "ssh.log"),
		"--account-dir", *dir,
	}
	if *noDirect {
		upArgs = append(upArgs, "--no-direct")
	}
	err = runUp(ctx, upArgs, false, nil, true)
	if ctx.Err() != nil {
		// 被停下来（卸载、关机）不算失败。
		return nil
	}
	return err
}

// A CLI toggle can finish while syncAccount is waiting for the network.
// Serialize only the local commit with cloud-control, never the HTTP request.
func applyControl(dir string, sent *nodeAccount, reply *syncReply, gateways func([]gatewayTarget)) error {
	unlock, err := lockInstallation(dir)
	if err != nil {
		return err
	}
	defer unlock()
	current, err := loadAccount(dir)
	if err != nil {
		return err
	}
	if current.DeviceID != sent.DeviceID || current.InstallID != sent.InstallID ||
		current.Generation != sent.Generation || current.CloudControl != sent.CloudControl {
		return errors.New("device or control setting changed during sync")
	}
	var keys []cloudKey
	if reply == nil {
		keys = savedCloudKeys(dir)
	} else {
		keys = reply.Keys
	}
	if err := writeSSHFile(dir, current.CloudControl, keys); err != nil {
		return err
	}
	if !current.CloudControl {
		gateways(nil)
	} else if reply != nil {
		gateways(reply.Gateways)
	}
	return nil
}

// accountLoop 在节点入网之后跑：把 SSH 信息和开关告诉账户，把账户放行的云电脑写进 ssh.json，
// 把账户说的发布版本交给自动更新（onNode）。
func accountLoop(ctx context.Context, dir string, gateways func([]gatewayTarget), onNode func(*update.Offer)) {
	writeFailures(dir, 0)
	os.Remove(filepath.Join(dir, "authkey"))
	// saveAccount replaces the file atomically. Check only its metadata between
	// heartbeats, without polling the network or decoding credentials on each tick.
	path := filepath.Join(dir, "account.json")
	poll := time.NewTicker(500 * time.Millisecond)
	defer poll.Stop()
	var previous os.FileInfo
	var next time.Time
	var lastControl *bool
	for first := true; ctx.Err() == nil; first = false {
		if !first {
			select {
			case <-ctx.Done():
				return
			case <-poll.C:
			}
		}
		info, _ := os.Stat(path)
		if previous != nil && info != nil && os.SameFile(previous, info) &&
			previous.ModTime() == info.ModTime() && time.Now().Before(next) {
			continue
		}
		previous = info
		acct, err := loadAccount(dir)
		if err != nil {
			log.Printf("account: %v", err)
			next = time.Now().Add(5 * time.Second)
		} else {
			changed := lastControl == nil || *lastControl != acct.CloudControl
			if changed {
				// 开关先在本机生效，再告诉账户。
				if err := applyControl(dir, acct, nil, gateways); err != nil {
					log.Printf("account: %v", err)
					previous = nil
					continue
				}
				control := acct.CloudControl
				lastControl = &control
			}
			if changed || !time.Now().Before(next) {
				reply, serr := syncAccount(ctx, dir, acct, false)
				switch {
				case errors.Is(serr, errDeviceGone):
					log.Printf("account: this device was removed from the account; stopping")
					leaveLocal(dir)
					os.Exit(0)
				case serr != nil:
					log.Printf("account: sync failed: %v", serr)
					next = time.Now().Add(30 * time.Second)
				default:
					if err := applyControl(dir, acct, reply, gateways); err != nil {
						log.Printf("account: %v", err)
						next = time.Now().Add(5 * time.Second)
						break
					}
					if onNode != nil {
						onNode(reply.Node)
					}
					if moved := networkMoved(acct, reply); moved != "" {
						// 账户换了网络：要一张新网络的入网凭证，退出让服务管理器用新的地址重启。
						log.Printf("account: the account network moved to %s; rejoining", moved)
						if rerr := rejoin(ctx, dir, acct); rerr != nil {
							log.Printf("account: rejoin failed: %v", rerr)
							next = time.Now().Add(30 * time.Second)
							break
						}
						os.Exit(1)
					}
					next = time.Now().Add(3 * time.Minute)
				}
			}
		}
	}
}

// ---------------------------------------------------------------- cloud-control, uninstall

func cmdWakeHelper(args []string) error {
	fs := flag.NewFlagSet("wake-helper", flag.ContinueOnError)
	dir := fs.String("dir", defaultNodeDir(), "安装目录")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if !(fs.Arg(0) == "allow" && fs.NArg() == 3 || fs.Arg(0) == "forget" && fs.NArg() == 2) {
		return errors.New("usage: pac-node wake-helper [--dir DIR] allow DEVICE_ID MAC | forget DEVICE_ID")
	}
	acct, err := loadAccount(*dir)
	if err != nil {
		return err
	}
	path, err := sshd.WakeGrantPath(*dir, acct.DeviceID, fs.Arg(1))
	if err != nil {
		return err
	}
	if fs.Arg(0) == "forget" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if !acct.CloudControl {
		return errors.New("代发唤醒包需要先允许云电脑控制本机")
	}
	mac, err := sshd.WakeAddress(fs.Arg(2))
	if err != nil {
		return err
	}
	b, err := json.Marshal(sshd.WakeGrant{Helper: acct.DeviceID, Target: fs.Arg(1), MAC: mac.String()})
	if err != nil {
		return err
	}
	return writeFileAtomic(path, append(b, '\n'), 0o600)
}

func cmdCloudControl(args []string) error {
	fs := flag.NewFlagSet("cloud-control", flag.ExitOnError)
	dir := fs.String("dir", defaultNodeDir(), "安装目录")
	fs.Parse(args)
	if fs.Arg(0) == "on" || fs.Arg(0) == "off" {
		unlock, err := lockInstallation(*dir)
		if err != nil {
			return err
		}
		defer unlock()
	}
	acct, err := loadAccount(*dir)
	if err != nil {
		return fmt.Errorf("这台设备还没有登记（%v）", err)
	}
	switch fs.Arg(0) {
	case "on", "off":
		acct.CloudControl = fs.Arg(0) == "on"
		if err := saveAccount(*dir, acct); err != nil {
			return err
		}
		// 关掉要立刻生效：ssh.json 这里就改，不等后台那一轮。
		if err := writeSSHFile(*dir, acct.CloudControl, savedCloudKeys(*dir)); err != nil {
			return err
		}
	case "", "status":
	default:
		return errors.New("usage: pac-node cloud-control on|off|status")
	}
	if acct.CloudControl {
		fmt.Println("允许云电脑控制这台设备：开")
	} else {
		fmt.Println("允许云电脑控制这台设备：关")
	}
	return nil
}

func waitForAccount(ctx context.Context, dir string) *nodeAccount {
	tick := time.NewTicker(10 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
			if acct, err := loadAccount(dir); err == nil {
				return acct
			}
		}
	}
}

func cmdUninstall(ctx context.Context, args []string) error {
	return uninstallDevice(ctx, args, stopForUninstall)
}

func uninstallDevice(ctx context.Context, args []string, stop func(string, serviceConfig) error) error {
	fs := flag.NewFlagSet("uninstall", flag.ExitOnError)
	dir := fs.String("dir", defaultNodeDir(), "安装目录")
	localOnly := fs.Bool("local-only", false, "只移除本机服务和安装文件，不注销账户里的原设备")
	fs.Parse(args)
	unlock, err := lockInstallation(*dir)
	if err != nil {
		return err
	}
	defer unlock()
	acct, err := loadAccount(*dir)
	if uerr := checkUninstallPrereq(*dir, acct); uerr != nil {
		return uerr
	}
	if *localOnly && err != nil {
		return fmt.Errorf("无法核对本机登记，未删除任何文件：%w", err)
	}
	cfg := serviceConfigFromAccount(acct)
	var id string
	if !*localOnly && acct != nil {
		id = machineID(ctx, acct.User)
		if acct.MachineID != "" && id != acct.MachineID {
			return errDifferentMachine
		}
	}
	if stopErr := stop(*dir, cfg); stopErr != nil {
		return stopErr
	}
	if !*localOnly && err == nil {
		body := map[string]any{"deviceId": acct.DeviceID, "installId": acct.InstallID, "machineId": id}
		lerr := controlPlanePost(ctx, acct.ControlPlane, "/api/devices/node/leave", acct.Token, acct.Proxy, body, nil)
		var api *apiError
		if errors.As(lerr, &api) && api.Code == "device_machine_mismatch" {
			*localOnly = true
		} else if lerr != nil && !(api != nil && api.Status == http.StatusUnauthorized) {
			fmt.Fprintf(os.Stderr, "账户里的记录没能删掉（%v）。可以在 PAC 的设备列表里移除它。\n", lerr)
			*localOnly = true
		}
	}
	if err := os.RemoveAll(*dir); err != nil && runtime.GOOS != "windows" {
		return err
	}
	if *localOnly {
		fmt.Println("仅已清理本机服务和安装文件，未注销账户中的原设备。")
	} else {
		fmt.Println("已卸载：这台设备不再属于你的 PAC 账户。")
	}
	return nil
}

// runLogFile 让没有管理器接日志的平台把日志写进安装目录；超过 5 MB 时留一份旧的。
func runLogFile(dir string) (*os.File, error) {
	path := filepath.Join(dir, "node.log")
	if st, err := os.Stat(path); err == nil && st.Size() > 5<<20 {
		os.Remove(path + ".1")
		os.Rename(path, path+".1")
	}
	return os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
}
