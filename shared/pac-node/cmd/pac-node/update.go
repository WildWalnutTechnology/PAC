package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/update"
	"github.com/wuzihuang/pac/pac-node/internal/version"
)

// selfProgram 是这个进程启动时的程序路径。更新会把正在跑的文件改名，之后再问系统就不是这个路径了。
var selfProgram = func() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, rerr := filepath.EvalSymlinks(exe); rerr == nil {
		return real
	}
	return exe
}()

// Keep the process's original file across service retries. An App update
// during backoff must not become the next attempt's baseline.
var programAtLaunch, _ = os.Stat(selfProgram)

// updateConfirmAfter 是新版本入网之后撑多久算站住了。
var updateConfirmAfter = 45 * time.Second

var guardOnce sync.Once

// guardUpdate 在节点启动的最前面跑：刚换上的版本连着起不来时换回上一个版本并退出。
func guardUpdate() {
	guardOnce.Do(func() {
		if selfProgram != "" && !isMacAppProgram(selfProgram) && update.GuardStart(selfProgram, version.Version, log.Printf) {
			os.Exit(1)
		}
	})
}

// macOS 的后台服务直接运行 Pac.app 里的程序。App 换入网凭证时原子替换标记文件，
// 不改签名包。读取凭证前就记下标记，这样启动期间收到的请求也不会漏掉。
func serviceRestartWatcher(authKeyFile string) func() bool {
	path := filepath.Join(filepath.Dir(authKeyFile), "service-restart")
	started, _ := os.Lstat(path)
	return func() bool {
		now, err := os.Lstat(path)
		return err == nil && now.Mode().IsRegular() && (started == nil || !sameFileState(started, now))
	}
}

// watchUpdate 跟着节点跑：这个版本站住了就确认；磁盘上换成了别的版本就让位（stop），由系统服务拉起新程序。
//
// 程序文件被 App 升级换掉时也让位：
// 文件变了、而且连着两次看都不再变（拷完了）就停下，由 launchd / 系统服务拉起新程序。
func watchUpdate(ctx context.Context, stop func(), restartRequested func() bool, ready <-chan struct{}) {
	program, started := selfProgram, programAtLaunch
	if program == "" {
		return
	}
	appManaged := isMacAppProgram(program)
	var pending os.FileInfo
	// Only confirmation needs a successful join. A replaced program or a
	// fresh join key must interrupt an attempt still using the old settings.
	var confirm <-chan time.Time
	if ready == nil {
		confirm = time.After(updateConfirmAfter)
	}
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ready:
			ready = nil
			confirm = time.After(updateConfirmAfter)
		case <-confirm:
			if !appManaged && update.Confirm(program, version.Version) {
				log.Printf("update: version %s is confirmed", version.Version)
			}
		case <-tick.C:
			if restartRequested != nil && restartRequested() {
				stop() // Arm the shutdown deadline even if the log sink stalls.
				log.Print("PAC requested a restart to reload the account network settings")
				return
			}
			if !appManaged {
				if m := update.Superseded(program, version.Version); m != nil {
					// 让发起更新的那条 SSH 会话把结果送出去。
					time.Sleep(time.Second)
					stop()
					log.Printf("update: the installed program changed (%s, %s → %s); restarting", m.State, m.Previous, m.Version)
					return
				}
			}
			now, err := os.Stat(program)
			if started == nil || err != nil || sameFileState(started, now) {
				pending = nil
				continue
			}
			if pending != nil && sameFileState(pending, now) {
				stop()
				log.Printf("update: %s was replaced (%d bytes, %s); restarting into it", program, now.Size(), now.ModTime().Format(time.RFC3339))
				return
			}
			pending = now
		}
	}
}

// sameFileState 说明两次看到的是同一个文件、内容没动过（大小和修改时间都一样）。
func sameFileState(a, b os.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

// installedProgram 找出服务跑的那一份程序。只有 pac-node install 装的那一份（目录里有 account.json）
// 才能更新；App 自带的设备服务跟着 App 更新。
func installedProgram(dir string) (string, error) {
	if isMacAppProgram(selfProgram) {
		return "", &update.Refusal{Code: "not_updatable", Msg: "The device service updates with PAC."}
	}
	var program string
	switch {
	case dir != "":
		program = nodeProgram(dir)
	case selfProgram != "" && filepath.Base(filepath.Dir(selfProgram)) == "bin":
		dir = filepath.Dir(filepath.Dir(selfProgram))
		program = selfProgram
	default:
		dir = defaultNodeDir()
		program = nodeProgram(dir)
	}
	if fileExists(filepath.Join(dir, "account.json")) && fileExists(program) {
		return program, nil
	}
	return "", &update.Refusal{Code: "not_updatable", Msg: "this pac-node belongs to PAC and updates with it"}
}

func fileExists(path string) bool {
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}

var versionLine = regexp.MustCompile(`pac-node\s+(\S+)`)

// programVersion 运行一个程序的 version，回它报的版本。
func programVersion(path string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "version").Output()
	if err != nil {
		return "", err
	}
	m := versionLine.FindSubmatch(out)
	if m == nil {
		return "", fmt.Errorf("unexpected answer %q", strings.TrimSpace(string(out)))
	}
	return string(m[1]), nil
}

type updateResult struct {
	OK      bool   `json:"ok"`
	Code    string `json:"code,omitempty"`
	Error   string `json:"error,omitempty"`
	Version string `json:"version"`
	// From 和 To 是换下来和换上去的版本。
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
	// Restarting：节点服务几秒内自己重启到新版本。
	Restarting bool           `json:"restarting,omitempty"`
	Program    string         `json:"program,omitempty"`
	Update     *update.Marker `json:"update,omitempty"`
	// Auto 是自动更新的状态（--status、--auto）。
	Auto *autoStatus `json:"auto,omitempty"`
}

// autoStatus 是 --status 和 --auto 输出里的自动更新部分。
type autoStatus struct {
	Enabled bool `json:"enabled"`
	// Offer 是最近一次账户同步说的发布版本、最低版本和灰度比例，OfferAt 是什么时候。
	Offer   *update.Offer `json:"offer,omitempty"`
	OfferAt *time.Time    `json:"offerAt,omitempty"`
	// InRollout 是这台设备在不在当前灰度比例的那一批里。
	InRollout bool `json:"inRollout"`
	// Reason 是按最近的同步现在的判断：update、current、not_in_rollout、rolled_back、pending、off、paused、no_offer。
	Reason string           `json:"reason"`
	Plan   *update.AutoPlan `json:"plan,omitempty"`
	// Next 是计划最早什么时候换（之后还要等空闲满 5 分钟，低于最低版本时不等）。
	Next    *time.Time           `json:"next,omitempty"`
	Last    *update.AutoAttempt  `json:"last,omitempty"`
	Blocked map[string]time.Time `json:"blocked,omitempty"`
}

// readAutoStatus 汇总节点目录 dir 里自动更新的状态。
func readAutoStatus(dir, current string, now time.Time) *autoStatus {
	s := update.ReadAuto(dir)
	deviceID := ""
	if acct, err := loadAccount(dir); err == nil {
		deviceID = acct.DeviceID
	}
	// 只看，不写：回滚的记录由节点自己记进状态文件。
	view := *s
	view.Blocked = map[string]time.Time{}
	for k, v := range s.Blocked {
		view.Blocked[k] = v
	}
	marker := update.ReadMarker(nodeProgram(dir))
	view.NoteRollback(marker, now)
	d := update.Decide(&view, view.Offer, current, deviceID, marker, now)
	st := &autoStatus{Enabled: view.Enabled(), Offer: view.Offer, Reason: d.Reason, Plan: view.Plan, Last: view.Last}
	if len(view.Blocked) > 0 {
		st.Blocked = view.Blocked
	}
	if !view.OfferAt.IsZero() {
		at := view.OfferAt
		st.OfferAt = &at
	}
	if view.Offer != nil {
		st.InRollout = update.InRollout(deviceID, view.Offer.RolloutPercent)
	}
	if view.Plan != nil && d.Reason == update.ReasonUpdate {
		next := view.Next()
		st.Next = &next
	} else {
		st.Plan = nil
	}
	return st
}

func printAutoStatus(a *autoStatus) {
	if a == nil {
		return
	}
	if a.Enabled {
		fmt.Println("自动更新：开（关闭：pac-node update --auto off）")
	} else {
		fmt.Println("自动更新：关（打开：pac-node update --auto on）")
	}
	when := func(t time.Time) string { return t.Local().Format("2006-01-02 15:04") }
	latest := ""
	if a.Offer != nil {
		latest = a.Offer.Latest
	}
	switch a.Reason {
	case update.ReasonUpdate:
		if a.Plan != nil && a.Next != nil {
			if a.Plan.Urgent {
				fmt.Printf("下次计划：换到 %s，最早 %s（低于最低版本，不等空闲）\n", a.Plan.Version, when(*a.Next))
			} else {
				fmt.Printf("下次计划：换到 %s，最早 %s，之后等没有会话满 5 分钟\n", a.Plan.Version, when(*a.Next))
			}
		} else {
			fmt.Printf("下次计划：换到 %s，等节点下一次和账户同步后排时间\n", latest)
		}
	case update.ReasonCurrent:
		fmt.Println("下次计划：无，已是账户发布的版本")
	case update.ReasonNotInRollout:
		fmt.Printf("下次计划：无，%s 正在灰度（%d%%），这台设备不在这一批\n", latest, a.Offer.RolloutPercent)
	case update.ReasonRolledBack:
		fmt.Printf("下次计划：无，%s 换上后起不来、已恢复，%s 之前不再自动尝试\n", latest, when(a.Blocked[latest]))
	case update.ReasonPending:
		fmt.Println("下次计划：无，刚换上的版本还在自检")
	case update.ReasonPaused:
		fmt.Println("下次计划：无，服务跑的不是安装目录里的那一份程序，自动更新停着（重装一次：pac-node install）")
	case update.ReasonNoOffer:
		fmt.Println("下次计划：无，还没从账户拿到发布的版本（节点在运行时每三分钟同步一次）")
	}
	if l := a.Last; l != nil {
		if l.OK {
			fmt.Printf("上一次自动更新：换到 %s，%s\n", l.Version, when(l.At))
		} else {
			fmt.Printf("上一次自动更新：%s 没换成（%s），%s\n", l.Version, l.Error, when(l.At))
		}
	}
}

// cmdUpdate 回退出码。
func cmdUpdate(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("update", flag.ExitOnError)
	dir := fs.String("dir", "", "安装目录（默认是这个程序所在的那一份，或 ~/.pac/node）")
	fromStdin := fs.Bool("stdin", false, "新程序从标准输入读（云电脑下发时用）")
	fromFile := fs.String("from", "", "新程序在本机的这个文件里")
	manifestB64 := fs.String("manifest", "", "清单（base64）")
	sigB64 := fs.String("sig", "", "清单的签名（base64）")
	manifestFile := fs.String("manifest-file", "", "清单文件 manifest.json")
	sigFile := fs.String("sig-file", "", "签名文件 manifest.sig")
	want := fs.String("version", "", "要装的版本（默认是账户现在发布的版本）")
	cp := fs.String("control-plane", "", "从哪里下载（默认是这台设备登记的账户地址）")
	status := fs.Bool("status", false, "只看现在的版本和上一次更新的结果")
	rollback := fs.Bool("rollback", false, "换回上一个版本")
	force := fs.Bool("force", false, "同一个版本也重装")
	asJSON := fs.Bool("json", false, "结果输出成一行 JSON")
	auto := fs.String("auto", "", "自动更新：on、off 或 status（默认开）")
	fs.Parse(args)

	res := updateResult{Version: version.Version}
	finish := func(err error) int {
		var refusal *update.Refusal
		switch {
		case err == nil:
			res.OK = true
		case errors.As(err, &refusal):
			res.Code, res.Error = refusal.Code, refusal.Msg
		default:
			res.Code, res.Error = "failed", err.Error()
		}
		if *asJSON {
			json.NewEncoder(os.Stdout).Encode(res)
		} else {
			switch {
			case err != nil:
				fmt.Fprintln(os.Stderr, version.CommandName+" update:", res.Error)
			case *rollback:
				fmt.Printf("已换回 %s（原来是 %s）。节点服务几秒内自己重启。\n", res.To, res.From)
			case res.Restarting:
				fmt.Printf("已换成 %s（原来是 %s）。节点服务几秒内自己重启；起不来会自动换回 %s。\n", res.To, res.From, res.From)
			case *auto != "":
				printAutoStatus(res.Auto)
			case *status:
				fmt.Printf("pac-node %s\n程序：%s\n", res.Version, res.Program)
				if u := res.Update; u != nil {
					fmt.Printf("上一次更新：%s → %s，%s，%s", u.Previous, u.Version, u.State, u.At.Local().Format("2006-01-02 15:04"))
					if u.Error != "" {
						fmt.Printf("（%s）", u.Error)
					}
					fmt.Println()
				}
				printAutoStatus(res.Auto)
			}
		}
		if err != nil {
			if res.Code == "up_to_date" {
				return 0
			}
			return 1
		}
		return 0
	}

	program, err := installedProgram(*dir)
	if err != nil {
		return finish(err)
	}
	res.Program = program
	current := version.Version
	if program != selfProgram {
		if current, err = programVersion(program); err != nil {
			return finish(fmt.Errorf("the installed pac-node does not answer: %w", err))
		}
		res.Version = current
	}
	nodeDir := filepath.Dir(filepath.Dir(program))
	if *auto != "" {
		switch *auto {
		case "on", "off":
			// 只写开关文件；节点下一次看（15 秒内）时按它清掉或重排计划。
			if werr := update.SetSwitch(nodeDir, *auto == "on"); werr != nil {
				return finish(werr)
			}
		case "status":
		default:
			return finish(&update.Refusal{Code: "usage", Msg: "usage: pac-node update --auto on|off|status"})
		}
		res.Auto = readAutoStatus(nodeDir, current, time.Now())
		return finish(nil)
	}
	if *status {
		res.Update = update.ReadMarker(program)
		res.Auto = readAutoStatus(nodeDir, current, time.Now())
		return finish(nil)
	}
	if *rollback {
		unlock, err := lockInstallation(nodeDir)
		if err != nil {
			return finish(err)
		}
		defer unlock()
		m, rerr := update.Rollback(program, "rolled back by hand")
		if rerr != nil {
			return finish(rerr)
		}
		res.From, res.To, res.Restarting = current, m.Previous, true
		return finish(nil)
	}

	var manifestRaw, sigRaw []byte
	var source io.Reader
	switch {
	case *fromStdin || *fromFile != "":
		if manifestRaw, err = inlineOrFile(*manifestB64, *manifestFile); err == nil {
			if *sigFile != "" {
				sigRaw, err = os.ReadFile(*sigFile)
			} else if sigRaw = []byte(*sigB64); len(sigRaw) == 0 {
				err = errors.New("missing signature")
			}
		}
		if err != nil {
			return finish(&update.Refusal{Code: "bad_manifest", Msg: "the release manifest and its signature are required: " + err.Error()})
		}
		if *fromStdin {
			source = os.Stdin
		} else {
			f, ferr := os.Open(*fromFile)
			if ferr != nil {
				return finish(ferr)
			}
			defer f.Close()
			source = f
		}
	default:
		dl := newDownloader(program, *cp)
		v := *want
		if v == "" {
			var latest struct {
				Version string `json:"version"`
			}
			body, lerr := dl.bytes(ctx, "/runtime/node/latest.json")
			if lerr == nil {
				lerr = json.Unmarshal(body, &latest)
			}
			if lerr != nil || latest.Version == "" {
				return finish(fmt.Errorf("cannot ask %s for the current version: %v", dl.base, lerr))
			}
			v = latest.Version
		}
		if c := update.Compare(v, current); c < 0 || (c == 0 && !*force) {
			res.To = v
			return finish(&update.Refusal{Code: "up_to_date", Msg: fmt.Sprintf("pac-node %s is already the current version", current)})
		}
		var body io.ReadCloser
		if manifestRaw, sigRaw, body, err = dl.release(ctx, v); err != nil {
			return finish(err)
		}
		defer body.Close()
		source = body
	}

	// 经 SSH 进来的更新（云电脑下发）不能重装同一个版本，更不能装旧的。
	remote := os.Getenv(sshd.EnvPeer) != ""
	marker, err := verifyAndApply(program, current, *want, manifestRaw, sigRaw, source, *force && !remote)
	if err != nil {
		return finish(err)
	}
	res.From, res.To, res.Restarting, res.Update = marker.Previous, marker.Version, true, marker
	return finish(nil)
}

// verifyAndApply 是手动、云电脑下发和自动更新共用的最后一步：验签名、核对版本、交给 update.Apply
// （只装更新的版本、核对 SHA-256、新程序自检）。want 不为空时清单必须正好是这个版本。
func verifyAndApply(program, current, want string, manifestRaw, sigRaw []byte, source io.Reader, allowSame bool) (*update.Marker, error) {
	manifest, err := update.VerifyManifest(manifestRaw, sigRaw)
	if err != nil {
		return nil, err
	}
	if want != "" && manifest.Version != want {
		return nil, &update.Refusal{Code: "bad_manifest", Msg: fmt.Sprintf("the manifest is for %s, not %s", manifest.Version, want)}
	}
	unlock, err := lockInstallation(filepath.Dir(filepath.Dir(program)))
	if err != nil {
		return nil, err
	}
	defer unlock()
	return update.Apply(update.Request{
		Program: program, Current: current, GOOS: runtime.GOOS, GOARCH: runtime.GOARCH,
		Manifest: manifest, Source: source, SelfCheck: programVersion, AllowSame: allowSame,
	})
}

// release 下载一个版本的清单、签名和这个平台的程序（程序是流，调用方关）。
func (d *downloader) release(ctx context.Context, v string) (manifest, sig []byte, body io.ReadCloser, err error) {
	base := "/runtime/node-" + url.PathEscape(v) + "/"
	if manifest, err = d.bytes(ctx, base+"manifest.json"); err == nil {
		sig, err = d.bytes(ctx, base+"manifest.sig")
	}
	if err != nil {
		return nil, nil, nil, fmt.Errorf("download failed: %w", err)
	}
	path := base + update.AssetName(runtime.GOOS, runtime.GOARCH)
	resp, err := d.open(ctx, path, 0)
	// 只给程序文件一次经控制面回源的机会。验签、版本和完整文件的 SHA-256 检查仍由 verifyAndApply 负责。
	resume := func(offset int64) (*http.Response, error) {
		return d.open(ctx, path+"?source=worker", offset)
	}
	if err == nil {
		return manifest, sig, &releaseBody{ReadCloser: resp.Body, resume: resume}, nil
	}
	resp, err = resume(0)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("download failed: %w", err)
	}
	return manifest, sig, resp.Body, nil
}

type releaseBody struct {
	io.ReadCloser
	offset int64
	resume func(int64) (*http.Response, error)
}

func (b *releaseBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	b.offset += int64(n)
	if err == nil || err == io.EOF || b.resume == nil {
		return n, err
	}
	b.ReadCloser.Close()
	resp, err := b.resume(b.offset)
	b.resume = nil
	if err != nil {
		return n, err
	}
	b.ReadCloser = resp.Body
	if n != 0 {
		return n, nil
	}
	return b.ReadCloser.Read(p)
}

// inlineOrFile 回 base64 参数或文件里的字节。
func inlineOrFile(b64, file string) ([]byte, error) {
	if file != "" {
		return os.ReadFile(file)
	}
	if b64 == "" {
		return nil, errors.New("missing")
	}
	return base64.StdEncoding.DecodeString(b64)
}

// downloader 从控制面取文件：先直接连，连不上再经安装时记下的代理。
type downloader struct {
	base  string
	proxy string
}

func newDownloader(program, override string) *downloader {
	d := &downloader{base: envOr("PAC_CONTROL_PLANE", defaultControlPlane), proxy: installProxy()}
	if acct, err := loadAccount(filepath.Dir(filepath.Dir(program))); err == nil {
		if acct.ControlPlane != "" {
			d.base = acct.ControlPlane
		}
		if acct.Proxy != "" {
			d.proxy = acct.Proxy
		}
	}
	if override != "" {
		d.base = override
	}
	d.base = strings.TrimRight(d.base, "/")
	return d
}

func (d *downloader) open(ctx context.Context, path string, offset int64) (*http.Response, error) {
	routes := []func(*http.Request) (*url.URL, error){func(*http.Request) (*url.URL, error) { return nil, nil }}
	if u, err := url.Parse(d.proxy); d.proxy != "" && err == nil {
		routes = append(routes, http.ProxyURL(u))
	}
	var last error
	for _, route := range routes {
		client := &http.Client{Transport: &http.Transport{Proxy: route, TLSHandshakeTimeout: 15 * time.Second, ResponseHeaderTimeout: 40 * time.Second}}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, d.base+path, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("user-agent", "pac-node")
		req.Header.Set("Accept-Encoding", "identity")
		if offset > 0 {
			req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
		}
		resp, err := client.Do(req)
		if err != nil {
			last = err
			continue
		}
		if offset > 0 {
			if resp.StatusCode != http.StatusPartialContent || !strings.HasPrefix(resp.Header.Get("Content-Range"), fmt.Sprintf("bytes %d-", offset)) {
				resp.Body.Close()
				return nil, fmt.Errorf("cannot resume %s at byte %d (status %d)", path, offset, resp.StatusCode)
			}
		} else if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, fmt.Errorf("%s answered %d", d.base+path, resp.StatusCode)
		}
		return resp, nil
	}
	return nil, last
}

func (d *downloader) bytes(ctx context.Context, path string) ([]byte, error) {
	resp, err := d.open(ctx, path, 0)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return io.ReadAll(io.LimitReader(resp.Body, 1<<20))
}

// ---------------------------------------------------------------- 自动更新

// autoUpdateTick 是自动更新多久看一次：有没有会话、计划到点没有。
var autoUpdateTick = 15 * time.Second

// autoUpdater 跟着 `pac-node run` 跑（docs/proposals/remote-control-v2.md 4.2）：账户同步拿到
// node: {latest, minimum, rolloutPercent} 后按设备 ID 判断在不在这一批，排一个 0–30 分钟的随机延迟，
// 到点后等没有会话满 5 分钟再换（低于最低版本时都不等）。换的那一步和手动 pac-node update 是同一条路：
// 下载、验发布签名、只装更新的版本、新程序自检；换上后 watchUpdate 让节点重启，起不来由 GuardStart 换回。
type autoUpdater struct {
	dir      string
	deviceID string
	program  string
	current  string
	// busy 说明现在有没有会话（SSH 命令、终端、sftp，直连的屏幕共享）。
	busy   func() bool
	apply  func(ctx context.Context, version string) (*update.Marker, error)
	now    func() time.Time
	jitter func(time.Duration) time.Duration
	logf   func(string, ...any)

	// active：这个进程就是安装目录里的那一份程序（经过符号链接也算），只有这时才自动更新。
	active bool

	mu   sync.Mutex
	idle *update.Idle
}

func newAutoUpdater(dir, deviceID string, busy func() bool) *autoUpdater {
	a := &autoUpdater{dir: dir, deviceID: deviceID, program: nodeProgram(dir), current: version.Version, busy: busy, now: time.Now, logf: log.Printf}
	a.apply = a.download
	a.idle = update.NewIdle(a.now())
	a.active = sameProgram(a.program, selfProgram)
	return a
}

// sameProgram 说明两个路径是不是同一个文件：比较前不解析符号链接时，/home → /data/home 这种安装永远对不上。
func sameProgram(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	if a == b {
		return true
	}
	sa, errA := os.Stat(a)
	sb, errB := os.Stat(b)
	return errA == nil && errB == nil && os.SameFile(sa, sb)
}

// pausedReason 是不自动更新时写进状态文件的原因，--status 据此说明。
const pausedReason = "the running node is not the installed program"

// Offer 收下一次账户同步里的 node；老的控制面不给（nil）时什么都不做。
func (a *autoUpdater) Offer(o *update.Offer) {
	if o == nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	s := update.ReadAuto(a.dir)
	offer := *o
	s.Offer, s.OfferAt = &offer, now.UTC()
	a.plan(s, now)
	a.save(s)
}

// plan 记下回滚、按最近的 Offer 判断并排计划。
func (a *autoUpdater) plan(s *update.AutoState, now time.Time) {
	if a.active {
		s.Paused = ""
	} else {
		s.Paused = pausedReason
	}
	marker := update.ReadMarker(a.program)
	s.NoteRollback(marker, now)
	d := update.Decide(s, s.Offer, a.current, a.deviceID, marker, now)
	if s.Schedule(d, now, a.jitter) && s.Plan != nil {
		if s.Plan.Urgent {
			a.logf("auto-update: %s is below the minimum %s; updating to %s now", a.current, s.Offer.Minimum, s.Plan.Version)
		} else {
			a.logf("auto-update: %s is available; updating after %s once idle for %v", s.Plan.Version, s.Plan.NotBefore.Local().Format(time.RFC3339), update.IdleBefore)
		}
	}
	if d.Reason == update.ReasonRolledBack {
		// 只在第一次说。
		if s.Last == nil || s.Last.Code != update.ReasonRolledBack || s.Last.Version != d.Version {
			a.logf("auto-update: %s was rolled back; not trying it again before %s", d.Version, d.BlockedUntil.Local().Format(time.RFC3339))
			s.Last = &update.AutoAttempt{Version: d.Version, At: now.UTC(), Code: update.ReasonRolledBack, Error: "rolled back after it did not stay up"}
		}
	}
}

func (a *autoUpdater) save(s *update.AutoState) {
	if err := update.WriteAuto(a.dir, s); err != nil {
		a.logf("auto-update: %v", err)
	}
}

// Run 每 autoUpdateTick 看一次，直到 ctx 结束。只有服务跑的就是安装目录里那一份程序时才自动更新。
func (a *autoUpdater) Run(ctx context.Context) {
	if !a.active {
		a.logf("auto-update: this process is not %s; automatic updates are paused", a.program)
		return
	}
	t := time.NewTicker(autoUpdateTick)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			a.tick(ctx)
		}
	}
}

// tick 是一次观察；到点了就换。回 true 表示换上了新版本。
func (a *autoUpdater) tick(ctx context.Context) bool {
	a.mu.Lock()
	now := a.now()
	a.idle.Observe(a.busy(), now)
	s := update.ReadAuto(a.dir)
	before, _ := json.Marshal(s)
	a.plan(s, now)
	due := s.Due(now, a.idle.For(now))
	// 换之前再看一眼：刚开始的会话不该被重启打断（低于最低版本时除外）。
	if due && !s.Plan.Urgent && a.busy() {
		a.idle.Observe(true, now)
		due = false
	}
	if after, _ := json.Marshal(s); string(after) != string(before) {
		a.save(s)
	}
	if !due {
		a.mu.Unlock()
		return false
	}
	target := s.Plan.Version
	a.mu.Unlock()

	a.logf("auto-update: updating %s → %s", a.current, target)
	marker, err := a.apply(ctx, target)

	a.mu.Lock()
	defer a.mu.Unlock()
	now = a.now()
	s = update.ReadAuto(a.dir)
	if err != nil {
		code, msg := "failed", err.Error()
		var refusal *update.Refusal
		if errors.As(err, &refusal) {
			code, msg = refusal.Code, refusal.Msg
		}
		s.Failed(target, code, msg, now)
		retry := ""
		if s.Plan != nil {
			retry = "; next try after " + s.Plan.RetryAt.Local().Format(time.RFC3339)
		}
		a.logf("auto-update: %s was not installed (%s: %s)%s", target, code, msg, retry)
		a.save(s)
		return false
	}
	s.Succeeded(marker.Version, now)
	a.save(s)
	a.logf("auto-update: installed %s; the node restarts into it and goes back to %s if it does not stay up", marker.Version, marker.Previous)
	return true
}

// download 是真正的更新：和 pac-node update --version V 一样，从账户的控制面下载并验签。
func (a *autoUpdater) download(ctx context.Context, v string) (*update.Marker, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	manifest, sig, body, err := newDownloader(a.program, "").release(ctx, v)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	return verifyAndApply(a.program, a.current, v, manifest, sig, body, false)
}
