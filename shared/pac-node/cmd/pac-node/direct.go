package main

// 设备间直连（pac-node/docs/screen-protocol-v2.md 第 6 节）的接线：`pac-node up` 带 --ssh-file 时
// （App 自带的节点和 pac-node run 都是）在私网的 3780 上听，验票和对接在 internal/direct。

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/wuzihuang/pac/pac-node/internal/direct"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

// directPortEnv 加在经 SSH 进来的命令的环境里：这台设备开着直连。
func directPortEnv() string { return direct.EnvPort + "=" + strconv.Itoa(direct.Port) }

// newDirectServer 用和 SSH 同一份 ssh.json（开关、云电脑的公钥）、同一份活动记录、同样的子进程环境。
func newDirectServer(n *tunnel.Node, sshSrv *sshd.Server, sshFile, self, accountDir string) *direct.Server {
	return &direct.Server{
		Listen:    func() (net.Listener, error) { return n.Listen("tcp", fmt.Sprintf(":%d", direct.Port)) },
		Classify:  n.ClassifyPeer,
		SSHFile:   sshFile,
		DeviceID:  nodeDeviceID(accountDir, filepath.Dir(sshFile)),
		ScreenRTC: n.ScreenRTC,
		Program:   self,
		Env:       slices.Clone(sshSrv.Env),
		Log:       sshSrv.Log,
		Logf:      log.Printf,
	}
}

// nodeDeviceID 是这台设备在账户里的 ID：pac-node install 装的从 account.json 读，
// App 自带的从 App 写在 ssh.json 旁边的 node.json 读。每次连接都重读（App 可能刚登记好）。
func nodeDeviceID(accountDir, stateDir string) func() string {
	return func() string {
		if accountDir != "" {
			if a, err := loadAccount(accountDir); err == nil && gatewayDeviceID.MatchString(a.DeviceID) {
				return a.DeviceID
			}
			return ""
		}
		return appNodeDeviceID(stateDir)
	}
}

// appNodeDeviceID 读 App 的节点记录 node.json 里的 deviceId；没有或不像设备 ID 时为空。
func appNodeDeviceID(dir string) string {
	b, err := os.ReadFile(filepath.Join(dir, "node.json"))
	if err != nil {
		return ""
	}
	var r struct {
		DeviceID string `json:"deviceId"`
	}
	if json.Unmarshal(b, &r) != nil || !gatewayDeviceID.MatchString(r.DeviceID) {
		return ""
	}
	return r.DeviceID
}

// nodeBusy 说明现在有没有会话：经 SSH 的命令、终端、sftp（屏幕共享也是一条 SSH 命令），或者直连的屏幕共享。
func nodeBusy(sshSrv *sshd.Server, d *direct.Server) bool {
	if sshSrv != nil && len(sshSrv.Status().Sessions) > 0 {
		return true
	}
	return d != nil && d.Active() > 0
}

// screenSessions 是正在进行的远程屏幕会话数：直连会话加上经 SSH 的 screen share 会话。
// 不含 screen info、screen snapshot、screen windows 等一次性命令；未开直连或未开 SSH 时对应部分为 0。
func screenSessions(sshSrv *sshd.Server, d *direct.Server) int {
	n := 0
	if d != nil {
		n += d.Active()
	}
	if sshSrv != nil {
		for _, s := range sshSrv.Status().Sessions {
			if isSSHScreenShare(s) {
				n++
			}
		}
	}
	return n
}

// isSSHScreenShare 精确识别一条经 SSH 执行的实时远程屏幕命令（screen share），
// 排除 screen info、screen snapshot、screen windows、screen input 等一次性命令以及普通 shell/sftp 会话。
func isSSHScreenShare(s sshd.Session) bool {
	if s.Kind != "exec" {
		return false
	}
	for _, seg := range splitCommandSegments(s.Command) {
		if len(seg) > 0 && seg[0] == "exec" {
			seg = seg[1:]
		}
		for len(seg) > 0 {
			if seg[0] == "env" || isEnvAssign(seg[0]) {
				seg = seg[1:]
				continue
			}
			break
		}
		if len(seg) >= 3 && isPacNodeCommand(seg[0]) && seg[1] == "screen" && seg[2] == "share" {
			return true
		}
	}
	return false
}

func isPacNodeCommand(cmd string) bool {
	switch cmd {
	case "$PAC_NODE_BIN", "${PAC_NODE_BIN}", "%PAC_NODE_BIN%", "Pac":
		return true
	}
	if isMacAppProgram(cmd) {
		return true
	}
	base := cmd
	if i := strings.LastIndexAny(base, `/\`); i >= 0 {
		base = base[i+1:]
	}
	return strings.EqualFold(base, "pac-node") || strings.EqualFold(base, "pac-node.exe")
}

func isEnvAssign(tok string) bool {
	k, _, ok := strings.Cut(tok, "=")
	if !ok || k == "" {
		return false
	}
	for i := 0; i < len(k); i++ {
		c := k[i]
		isAlpha := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
		isDigit := c >= '0' && c <= '9'
		if !isAlpha && (!isDigit || i == 0) {
			return false
		}
	}
	return true
}

// splitCommandSegments 按空白、单双引号和常见命令分隔符（; && || | & 换行）拆成简单命令列表。
func splitCommandSegments(cmd string) [][]string {
	var segs [][]string
	var cur []string
	var tok strings.Builder
	inTok := false
	var quote byte
	flushTok := func() {
		if inTok {
			cur = append(cur, tok.String())
			tok.Reset()
			inTok = false
		}
	}
	flushSeg := func() {
		flushTok()
		if len(cur) > 0 {
			segs = append(segs, cur)
			cur = nil
		}
	}
	for i := 0; i < len(cmd); i++ {
		c := cmd[i]
		if quote != 0 {
			if c == quote {
				quote = 0
			} else {
				tok.WriteByte(c)
			}
			continue
		}
		switch c {
		case '\'', '"':
			quote = c
			inTok = true
		case ' ', '\t':
			flushTok()
		case ';', '\n', '\r', '|', '&':
			flushSeg()
			if (c == '&' || c == '|') && i+1 < len(cmd) && cmd[i+1] == c {
				i++
			}
		default:
			tok.WriteByte(c)
			inTok = true
		}
	}
	flushSeg()
	return segs
}

type statusBuffer struct {
	header http.Header
	code   int
	body   bytes.Buffer
}

func (b *statusBuffer) Header() http.Header { return b.header }

func (b *statusBuffer) WriteHeader(code int) {
	if b.code == 0 {
		b.code = code
	}
}

func (b *statusBuffer) Write(p []byte) (int, error) {
	if b.code == 0 {
		b.code = http.StatusOK
	}
	return b.body.Write(p)
}

func copyHeaders(dst, src http.Header) {
	for k, vs := range src {
		for _, v := range vs {
			dst.Add(k, v)
		}
	}
}

// statusWithScreenSessions 包装本机状态处理器：给 GET /status（以及同一处理器返回状态 JSON 的根路径 /）
// 补上整型字段 screenSessions，保留原有所有字段与其他路径行为。
func statusWithScreenSessions(base http.Handler, count func() int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/status" && r.URL.Path != "/" {
			base.ServeHTTP(w, r)
			return
		}
		rec := &statusBuffer{header: make(http.Header)}
		base.ServeHTTP(rec, r)
		code := rec.code
		if code == 0 {
			code = http.StatusOK
		}
		if code == http.StatusOK {
			var obj map[string]json.RawMessage
			if err := json.Unmarshal(rec.body.Bytes(), &obj); err == nil && obj != nil {
				n := 0
				if count != nil {
					n = count()
				}
				obj["screenSessions"] = json.RawMessage(strconv.Itoa(n))
				copyHeaders(w.Header(), rec.header)
				w.Header().Del("Content-Length")
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				enc := json.NewEncoder(w)
				enc.SetIndent("", "  ")
				enc.Encode(obj)
				return
			}
		}
		copyHeaders(w.Header(), rec.header)
		w.WriteHeader(code)
		w.Write(rec.body.Bytes())
	})
}

// directStatusHandler 是本机状态端点上的 GET /direct：直连开着没有、正在进行几个直连屏幕会话。
func directStatusHandler(d *direct.Server) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"listening": d.Listening(), "port": direct.Port, "active": d.Active()})
	})
}
