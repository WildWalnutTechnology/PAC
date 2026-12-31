package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/caps"
	"github.com/wuzihuang/pac/pac-node/internal/channel"
	"github.com/wuzihuang/pac/pac-node/internal/grants"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

// ---------------------------------------------------------------- try 用的本机流

// localDuplex 让 try 的 exec.stream、terminal.open 直接用本进程的标准输入输出。
type localDuplex struct{ in chan *caps.Frame }

func (localStreams) Duplex(_ context.Context, _, _ string) (caps.Duplex, error) {
	d := &localDuplex{in: make(chan *caps.Frame, 16)}
	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := os.Stdin.Read(buf)
			if n > 0 {
				d.in <- &caps.Frame{Data: append([]byte(nil), buf[:n]...)}
			}
			if err != nil {
				d.in <- &caps.Frame{EOF: true}
				return
			}
		}
	}()
	return d, nil
}

func (d *localDuplex) Send(data []byte, meta string, eof bool) error {
	if strings.Contains(meta, `"fd":2`) {
		_, err := os.Stderr.Write(data)
		return err
	}
	_, err := os.Stdout.Write(data)
	return err
}

func (d *localDuplex) Recv() (*caps.Frame, error) {
	f, ok := <-d.in
	if !ok {
		return nil, io.EOF
	}
	return f, nil
}

func (d *localDuplex) Close() error { return nil }

// ---------------------------------------------------------------- 本机确认弹窗

// askLocally 在本机弹窗问要不要放宽授权（2.8「勾上新能力时台式机本机会弹一次确认」）。
// 没有图形界面或弹窗工具时返回 false（请求留在待确认列表里，可以用 CLI 或菜单栏确认）。
func askLocally(ctx context.Context, device string, p grants.Pending) bool {
	from := p.RequestedBy
	if from == "" {
		from = "云电脑"
	}
	text := fmt.Sprintf("%s 请求修改「%s」借出的能力：\n\n%s", from, device, p.Summary)
	if p.Reason != "" {
		text += "\n\n说明：" + p.Reason
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	switch runtime.GOOS {
	case "darwin":
		cmd := exec.CommandContext(ctx, "osascript",
			"-e", "on run argv",
			"-e", `display dialog (item 1 of argv) with title "PAC 设备协同" buttons {"拒绝", "允许"} default button "拒绝" cancel button "拒绝" with icon caution`,
			"-e", "end run", text)
		out, err := cmd.Output()
		return err == nil && strings.Contains(string(out), "允许")
	case "linux":
		if _, err := exec.LookPath("zenity"); err != nil || (os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "") {
			return false
		}
		return exec.CommandContext(ctx, "zenity", "--question", "--title=PAC 设备协同", "--ok-label=允许", "--cancel-label=拒绝", "--text="+text).Run() == nil
	}
	return false
}

// ---------------------------------------------------------------- pac join

const defaultControlPlane = "https://www.pac.computer"

type pairStart struct {
	Code       string `json:"code"`
	PairID     string `json:"pairId"`
	PollSecret string `json:"pollSecret"`
	ExpiresAt  any    `json:"expiresAt"`
}

// PairRoute 是控制面给的「设备到云电脑」的路由（POST /api/app/devices/:id/servers/:hostId 的响应）。
type PairRoute struct {
	Status   string `json:"status"`
	DeviceID string `json:"deviceId"`
	Cloud    *struct {
		Host     string   `json:"host"`
		Port     int      `json:"port"`
		User     string   `json:"user"`
		HostKeys []string `json:"hostKeys"`
		Channel  string   `json:"channel"`
	} `json:"cloud"`
	Route *struct {
		Type        string `json:"type"`
		Hostname    string `json:"hostname"`
		ControlURL  string `json:"controlUrl"`
		AuthKey     string `json:"authKey"`
		Proxy       string `json:"proxy"`
		Control     string `json:"control"`  // relay：控制面地址
		ServerID    string `json:"serverId"` // relay：云电脑（server-…）
		NeedsHopKey bool   `json:"needsHopKey"`
		Hop         *struct {
			Host     string   `json:"host"`
			Port     int      `json:"port"`
			User     string   `json:"user"`
			HostKeys []string `json:"hostKeys"`
		} `json:"hop"`
	} `json:"route"`
}

// cmdJoin：没有界面的服务器加入（2.12）。生成密钥 → 向控制面要一个配对码 → 你在任意一台已登录的 App 里输入 →
// 控制面登记设备、发路由 → 写好配置。之后 `pac-node device`（或 systemd）就能连上。
func cmdJoin(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("join", flag.ExitOnError)
	name := fs.String("name", "", "设备名，例如 训练服务器")
	cp := fs.String("control-plane", envOr("PAC_CONTROL_PLANE", defaultControlPlane), "控制面地址")
	cfgPath := fs.String("config", channel.DefaultConfigPath(), "配置文件")
	fs.Parse(args)
	if strings.TrimSpace(*name) == "" {
		h, _ := os.Hostname()
		*name = strings.SplitN(h, ".", 2)[0]
	}
	path := grants.ExpandHome(*cfgPath)
	dir := filepath.Dir(path)
	sshKey, signKey, err := channel.GenerateKeys(dir, false)
	if err != nil {
		return err
	}
	cfg := &channel.Config{Name: *name, StateDir: "state", SSHKey: filepath.Base(sshKey), SigningKey: filepath.Base(signKey)}
	if b, err := os.ReadFile(path); err == nil {
		json.Unmarshal(b, cfg)
		cfg.Name = *name
	}
	if err := channel.SaveConfig(path, cfg); err != nil {
		return err
	}
	cfg, err = channel.LoadConfig(path)
	if err != nil {
		return err
	}
	sshPub, signPub, err := channel.PublicKeys(cfg)
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]string{"name": *name, "os": runtime.GOOS, "sshPublicKey": sshPub, "signingPublicKey": signPub})
	var start pairStart
	if err := httpJSON(ctx, "POST", strings.TrimRight(*cp, "/")+"/api/devices/pair/start", "", body, &start); err != nil {
		return fmt.Errorf("pair start: %w", err)
	}
	fmt.Printf("\n  配对码：%s\n\n  在任意一台已登录的 PAC 里打开「设置 · 设备协同 · 添加设备」，输入这个配对码。10 分钟内有效。\n\n", start.Code)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(3 * time.Second):
		}
		var st PairRoute
		if err := httpJSON(ctx, "GET", strings.TrimRight(*cp, "/")+"/api/devices/pair/"+start.PairID, start.PollSecret, nil, &st); err != nil {
			fmt.Fprintln(os.Stderr, "pac-node join:", err)
			continue
		}
		switch st.Status {
		case "pending":
			continue
		case "expired":
			return errors.New("配对码已过期，请重新运行 pac-node join")
		case "claimed":
			if err := applyPairRoute(path, cfg, &st); err != nil {
				return err
			}
			fmt.Printf("已加入：设备 ID %s，配置写在 %s。\n", st.DeviceID, path)
			if st.Cloud == nil {
				fmt.Println("还没有指定云电脑：在 App 里把这台设备加到一台云电脑上，然后重新运行 pac-node join 或 pac-node device init --cloud-host ... --host-key ...")
			} else {
				fmt.Println("现在可以运行 pac-node device（服务器上建议交给 systemd）。所有能力默认关闭，用 pac-node grants allow ... 打开。")
			}
			return nil
		}
	}
}

// applyPairRoute 把控制面给的设备 ID 和路由写进配置。
func applyPairRoute(path string, cfg *channel.Config, st *PairRoute) error {
	cfg.DeviceID = st.DeviceID
	if st.Cloud != nil {
		cfg.Cloud.Host, cfg.Cloud.Port, cfg.Cloud.User, cfg.Cloud.Channel = st.Cloud.Host, st.Cloud.Port, st.Cloud.User, st.Cloud.Channel
		cfg.Cloud.HostKey = pickHostKey(st.Cloud.HostKeys)
	}
	if r := st.Route; r != nil {
		dir := filepath.Dir(path)
		switch r.Type {
		case "tailnet":
			ts := &tunnel.TsnetConfig{ControlURL: r.ControlURL, StateDir: filepath.Join(dir, "tsnet"), Hostname: tsHostname(cfg.Name)}
			if r.AuthKey != "" {
				kf := filepath.Join(dir, "authkey")
				if err := os.WriteFile(kf, []byte(r.AuthKey), 0o600); err != nil {
					return err
				}
				ts.AuthKeyFile = kf
			}
			cfg.Route = tunnel.Route{Type: "tailnet", Tsnet: ts}
		case "ssh-jump":
			if r.Hop != nil {
				cfg.Route = tunnel.Route{Type: "ssh-jump", Hop: &tunnel.Hop{Host: r.Hop.Host, Port: r.Hop.Port, User: r.Hop.User, HostKey: pickHostKey(r.Hop.HostKeys), Key: filepath.Join(dir, "hop_key")}}
			}
			fmt.Println("仅中继模式使用旧版 SSH 跳板，请把登录密钥放到", filepath.Join(dir, "hop_key"))
		case "http-connect":
			cfg.Route = tunnel.Route{Type: "http-connect", Proxy: r.Proxy}
		case "relay":
			// 仅中继模式下，设备用自己的签名密钥换票。
			cfg.Route = tunnel.Route{Type: "relay", Relay: &tunnel.RelayRoute{Control: r.Control, DeviceID: st.DeviceID, ServerID: r.ServerID, SigningKey: absoluteIn(dir, cfg.SigningKey)}}
		}
	}
	return channel.SaveConfig(path, cfg)
}

// absoluteIn 把配置里相对配置文件写的路径变成绝对路径（路由里的路径不会再被解析）。
func absoluteIn(dir, path string) string {
	if path == "" || filepath.IsAbs(path) {
		return path
	}
	return filepath.Join(dir, path)
}

func pickHostKey(keys []string) string {
	for _, k := range keys {
		if strings.HasPrefix(k, "ssh-ed25519 ") {
			return k
		}
	}
	if len(keys) > 0 {
		return keys[0]
	}
	return ""
}

func tsHostname(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "pac-device"
	}
	return "pac-" + b.String()
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func httpJSON(ctx context.Context, method, url, bearer string, body []byte, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, rd)
	if err != nil {
		return err
	}
	req.Header.Set("content-type", "application/json")
	if bearer != "" {
		req.Header.Set("authorization", "Bearer "+bearer)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		json.Unmarshal(b, &e)
		if e.Error == "" {
			e.Error = strings.TrimSpace(string(b))
		}
		return fmt.Errorf("%s %s: %d %s", method, url, resp.StatusCode, e.Error)
	}
	return json.Unmarshal(b, out)
}
