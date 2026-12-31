package main

// pac-node app-update request|status（pac-node/docs/screen-protocol-v2.md 第 9 节）：云电脑经设备 SSH
// 叫这台设备上的 PAC App 更新。节点只在 App 的状态目录里写一个请求文件、读 App 写的进度，
// 检查、下载、安装都由 App 主进程做。
//
//	<App 的 pac 状态目录>/app-update/request.json   {"id":"…","at":"…"}，这条命令写
//	<App 的 pac 状态目录>/app-update/status.json    {"id","state","version","error?","at"}，App 写
//
// App 的 pac 状态目录是 App 节点目录（<App 状态目录>/pac/device，ssh.json、node.json 在里面）的上一级，
// 即 <App 状态目录>/pac。节点目录按顺序从这几处找：--dir 给的 pac 状态目录；经 SSH 进来时
// PAC_NODE_SCREEN_FILE（节点目录里的 screen.json）所在的目录；App 写的 ~/.pac/device-node.json 里的 directory。
// 节点目录里有 account.json 的是 pac-node install 装的，没有 App，回 not_app_managed。

import (
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"path/filepath"
	"time"
)

const (
	appUpdateDir     = "app-update"
	appUpdateRequest = "request.json"
	appUpdateStatus  = "status.json"
)

// appUpdateEnv 是这条命令看的外部环境；测试里换掉。
type appUpdateEnv struct {
	getenv func(string) string
	home   string
	now    func() time.Time
	out    io.Writer
}

func cmdAppUpdate(args []string) int {
	home, _ := os.UserHomeDir()
	return appUpdate(args, appUpdateEnv{getenv: os.Getenv, home: home, now: time.Now, out: os.Stdout})
}

var errNotAppManaged = errors.New("PAC does not manage this device service")

// appStateDir 找出 App 的 pac 状态目录。
func appStateDir(explicit string, env appUpdateEnv) (string, error) {
	if explicit != "" {
		dir := filepath.Clean(explicit)
		if isAppNodeDir(filepath.Join(dir, "device")) {
			return dir, nil
		}
		return "", errNotAppManaged
	}
	var candidates []string
	if f := env.getenv(envScreenFile); f != "" && filepath.IsAbs(f) {
		candidates = append(candidates, filepath.Dir(f))
	}
	if dir := registeredDeviceDir(env.home); dir != "" {
		candidates = append(candidates, dir)
	}
	for _, dir := range candidates {
		if fileExists(filepath.Join(dir, "account.json")) {
			// pac-node install 装的：没有 App 可叫。
			return "", errNotAppManaged
		}
		if isAppNodeDir(dir) {
			return filepath.Dir(dir), nil
		}
	}
	return "", errNotAppManaged
}

// registeredDeviceDir 只读当前用户的 PAC App 写入的本机设备指针。
func registeredDeviceDir(home string) string {
	if home == "" {
		return ""
	}
	b, err := os.ReadFile(filepath.Join(home, ".pac", "device-node.json"))
	var p struct {
		Directory string `json:"directory"`
	}
	if err != nil || json.Unmarshal(b, &p) != nil || !filepath.IsAbs(p.Directory) {
		return ""
	}
	return filepath.Clean(p.Directory)
}

// isAppNodeDir：App 的节点目录叫 device，里面有 App 写的 node.json，没有 install 的 account.json。
func isAppNodeDir(dir string) bool {
	if filepath.Base(dir) != "device" || fileExists(filepath.Join(dir, "account.json")) {
		return false
	}
	b, err := os.ReadFile(filepath.Join(dir, "node.json"))
	if err != nil {
		return false
	}
	var obj map[string]any
	return json.Unmarshal(b, &obj) == nil
}

func appUpdate(args []string, env appUpdateEnv) int {
	enc := json.NewEncoder(env.out)
	fail := func(code, msg string) int {
		enc.Encode(map[string]any{"ok": false, "code": code, "error": msg})
		return 1
	}
	if len(args) == 0 || (args[0] != "request" && args[0] != "status") {
		return fail("usage", "usage: pac-node app-update request|status [--dir PAC_STATE_DIR]")
	}
	fs := flag.NewFlagSet("app-update "+args[0], flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dir := fs.String("dir", "", "PAC 的 pac 状态目录（默认从这台设备的节点目录推出来）")
	if err := fs.Parse(args[1:]); err != nil || fs.NArg() != 0 {
		return fail("usage", "usage: pac-node app-update request|status [--dir PAC_STATE_DIR]")
	}
	pacDir, err := appStateDir(*dir, env)
	if err != nil {
		return fail("not_app_managed", err.Error())
	}
	folder := filepath.Join(pacDir, appUpdateDir)
	switch args[0] {
	case "request":
		req := map[string]string{"id": randomHex(16), "at": env.now().UTC().Format(time.RFC3339)}
		b, _ := json.Marshal(req)
		if err := os.MkdirAll(folder, 0o700); err != nil {
			return fail("failed", err.Error())
		}
		if err := writeFileAtomic(filepath.Join(folder, appUpdateRequest), append(b, '\n'), 0o600); err != nil {
			return fail("failed", err.Error())
		}
		enc.Encode(map[string]any{"ok": true, "id": req["id"], "at": req["at"], "path": filepath.Join(folder, appUpdateRequest)})
		return 0
	default:
		path := filepath.Join(folder, appUpdateStatus)
		f, err := os.Open(path)
		if errors.Is(err, os.ErrNotExist) {
			// App 还没写过进度（还没看到请求，或者是不认识这个请求的旧 App）。
			res := map[string]any{"ok": true, "state": "none", "path": path}
			if b, rerr := os.ReadFile(filepath.Join(folder, appUpdateRequest)); rerr == nil {
				var req map[string]any
				if json.Unmarshal(b, &req) == nil {
					res["request"] = req
				}
			}
			enc.Encode(res)
			return 0
		}
		if err != nil {
			return fail("failed", err.Error())
		}
		defer f.Close()
		b, err := io.ReadAll(io.LimitReader(f, 64<<10))
		var st map[string]any
		if err != nil || json.Unmarshal(b, &st) != nil || st == nil {
			return fail("bad_status", "PAC's update status cannot be read")
		}
		st["ok"] = true
		enc.Encode(st)
		return 0
	}
}
