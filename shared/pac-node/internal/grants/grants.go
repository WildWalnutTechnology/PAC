// Package grants 是设备本机的授权库和使用记录（ARCHITECTURE 2.8、2.14）。
//
// 授权存在本机一个 JSON 文件里，所有能力默认关闭。每次调用都在本机再查一遍，
// 不管云电脑那边的镜像怎么说。
package grants

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// Toggle 是只有开关的授权。
type Toggle struct {
	Allow bool `json:"allow"`
}

// GPU 授权。Exclusive 是同时发放的独占租约数（由云电脑执行，设备只做记录）。
type GPU struct {
	Allow     bool `json:"allow"`
	Exclusive int  `json:"exclusive,omitempty"`
}

// Exec 授权：命令只能在 Workdir 里执行；Deny 里的命令名一律拒绝。
// 终端（terminal.open、exec.stream）和 pac run 的目录同步（sync.push、sync.pull）也归它管。
// Gateway 为真时，仅中继模式也允许（2.13：这些命令可以联网，云电脑可能因此得知你的公网 IP）。
type Exec struct {
	Allow   bool     `json:"allow"`
	Workdir string   `json:"workdir,omitempty"`
	Deny    []string `json:"deny,omitempty"`
	Gateway bool     `json:"gateway,omitempty"`
	// Terminal 允许交互式终端（terminal.open 不带命令时开一个 shell）。shell 里敲的命令
	// 没法逐条按 deny 检查，所以单独一个开关，默认关闭。
	Terminal bool `json:"terminal,omitempty"`
}

// Forward 授权：只能把列出的本机端口借给云电脑（例如 Ollama 的 11434）。
type Forward struct {
	Allow bool  `json:"allow"`
	Ports []int `json:"ports,omitempty"`
}

// Root 是一个授权目录。Mode 为 ro 或 rw。
type Root struct {
	Path string `json:"path"`
	Mode string `json:"mode"`
}

// Files 授权：只能读写 Roots 里的目录。
type Files struct {
	Allow bool   `json:"allow"`
	Roots []Root `json:"roots,omitempty"`
}

// Clipboard 授权：Allow 允许读，Write 另外允许写。
type Clipboard struct {
	Allow bool `json:"allow"`
	Write bool `json:"write,omitempty"`
}

// Set 是各项能力的授权。
type Set struct {
	System    Toggle    `json:"system"`
	Camera    Toggle    `json:"camera"`
	GPU       GPU       `json:"gpu"`
	Exec      Exec      `json:"exec"`
	Files     Files     `json:"files"`
	Clipboard Clipboard `json:"clipboard"`
	Notify    Toggle    `json:"notify"`
	Mic       Toggle    `json:"mic"`
	Screen    Toggle    `json:"screen"`
	Forward   Forward   `json:"forward"`
	OpenURL   Toggle    `json:"open_url"`
}

// Routing 是接单偏好，云电脑调度时参考，设备不执行。
type Routing struct {
	Accepts      []string `json:"accepts,omitempty"`
	Preference   string   `json:"preference,omitempty"` // prefer | normal | rarely | manual
	OnlyWhenIdle bool     `json:"only_when_idle,omitempty"`
}

// Grants 是授权文件的全部内容。
type Grants struct {
	Version uint64 `json:"version"`
	Device  string `json:"device,omitempty"`
	// Paused 为真时暂停借出：所有能力都不借，授权内容保留。
	Paused   bool                `json:"paused,omitempty"`
	Grants   Set                 `json:"grants"`
	ByBot    map[string][]string `json:"by_bot,omitempty"`
	RoleNote string              `json:"role_note,omitempty"`
	Routing  *Routing            `json:"routing,omitempty"`
	Updated  string              `json:"updated_at,omitempty"`
}

// DefaultExecDeny 总是拒绝的命令名，和授权文件里的 deny 合并。
var DefaultExecDeny = []string{"shutdown", "reboot", "halt", "poweroff", "restart", "sudo", "su", "doas"}

// Keys 是授权文件里的能力键，按显示顺序。
var Keys = []string{"system", "camera", "mic", "screen", "gpu", "exec", "files", "forward", "clipboard", "notify", "open_url"}

// capKeys 把能力名映射到授权键。
var capKeys = map[string]string{
	"system.info":     "system",
	"gpu.status":      "gpu",
	"exec":            "exec",
	"file.list":       "files",
	"file.read":       "files",
	"file.write":      "files",
	"camera.capture":  "camera",
	"clipboard.read":  "clipboard",
	"clipboard.write": "clipboard",
	"notify":          "notify",
	"exec.stream":     "exec",
	"terminal.open":   "exec",
	"sync.push":       "exec",
	"sync.pull":       "exec",
	"mic.record":      "mic",
	"screen.snapshot": "screen",
	"forward.open":    "forward",
	"open_url":        "open_url",
}

// CapNames 返回所有能力名，按名字排序。
func CapNames() []string {
	out := make([]string, 0, len(capKeys))
	for k := range capKeys {
		out = append(out, k)
	}
	slices.Sort(out)
	return out
}

// GatewayBlocked 是仅中继模式一律禁用的能力（2.13：设备会直接访问 Agent 给的网址）。
var GatewayBlocked = map[string]bool{"open_url": true}

// gatewayNeedsOptIn 是仅中继模式默认关闭、要在 exec.gateway 里单独打开的能力（命令可以联网）。
var gatewayNeedsOptIn = map[string]bool{"exec": true, "exec.stream": true, "terminal.open": true}

// KeyFor 返回能力对应的授权键。
func KeyFor(capName string) (string, bool) {
	k, ok := capKeys[capName]
	return k, ok
}

// DeniedError 表示授权不允许。
type DeniedError struct{ Reason string }

func (e *DeniedError) Error() string { return "denied: " + e.Reason }

// IsDenied 判断 err 是否是授权拒绝。
func IsDenied(err error) bool {
	var d *DeniedError
	return errors.As(err, &d)
}

func deny(format string, a ...any) error { return &DeniedError{Reason: fmt.Sprintf(format, a...)} }

// Allowed 判断能力在本机授权里是否打开（不看 Bot）。
func (g *Grants) Allowed(capName string) bool {
	if g == nil || g.Paused {
		return false
	}
	s := &g.Grants
	switch capName {
	case "system.info":
		return s.System.Allow
	case "gpu.status":
		return s.GPU.Allow
	case "exec", "exec.stream", "sync.push", "sync.pull":
		return s.Exec.Allow && s.Exec.Workdir != ""
	case "terminal.open":
		return s.Exec.Allow && s.Exec.Workdir != "" && s.Exec.Terminal
	case "mic.record":
		return s.Mic.Allow
	case "screen.snapshot":
		return s.Screen.Allow
	case "forward.open":
		return s.Forward.Allow && len(s.Forward.Ports) > 0
	case "open_url":
		return s.OpenURL.Allow
	case "file.list", "file.read":
		return s.Files.Allow && len(s.Files.Roots) > 0
	case "file.write":
		if !s.Files.Allow {
			return false
		}
		for _, r := range s.Files.Roots {
			if r.Mode == "rw" {
				return true
			}
		}
		return false
	case "camera.capture":
		return s.Camera.Allow
	case "clipboard.read":
		return s.Clipboard.Allow
	case "clipboard.write":
		return s.Clipboard.Allow && s.Clipboard.Write
	case "notify":
		return s.Notify.Allow
	}
	return false
}

// CheckRoute 检查仅中继模式的额外限制，包括旧版 SSH 跳板和 HTTP 代理。
func (g *Grants) CheckRoute(capName string, gateway bool) error {
	if !gateway {
		return nil
	}
	if GatewayBlocked[capName] {
		return deny("%s is disabled in relay-only mode", capName)
	}
	if gatewayNeedsOptIn[capName] && !g.Grants.Exec.Gateway {
		return deny("%s requires exec.gateway in relay-only mode. Commands can reveal this device's public IP.", capName)
	}
	return nil
}

// OfferedOnRoute 返回授权打开、并且在当前路径下可用的能力名。
func (g *Grants) OfferedOnRoute(candidates []string, gateway bool) []string {
	var out []string
	for _, c := range candidates {
		if g.Allowed(c) && g.CheckRoute(c, gateway) == nil {
			out = append(out, c)
		}
	}
	slices.Sort(out)
	return out
}

// AllowPort 判断本机端口 port 是否授权转发。
func (g *Grants) AllowPort(port int) bool {
	return g.Allowed("forward.open") && slices.Contains(g.Grants.Forward.Ports, port)
}

// Check 是每次调用前的本机检查：能力已打开，并且（有 Bot 时）这个 Bot 被允许。
//
// by_bot 的规则：为空时不限制 Bot；不为空时，带 bot_id 的调用只有在
// by_bot[bot_id] 里列出了这项能力（授权键、能力名或 "*"）才允许，没列出的 Bot 一律拒绝。
// 不带 bot_id 的调用（你自己或会话里的 Agent）不受 by_bot 限制。
func (g *Grants) Check(capName, botID string) error {
	if _, ok := capKeys[capName]; !ok {
		return deny("unknown capability %q", capName)
	}
	if g.Paused {
		return deny("lending is paused on this device")
	}
	if !g.Allowed(capName) {
		return deny("%s is not granted on this device", capName)
	}
	if botID != "" && len(g.ByBot) > 0 {
		list, ok := g.ByBot[botID]
		if !ok {
			return deny("bot %q is not allowed on this device", botID)
		}
		key := capKeys[capName]
		if !slices.Contains(list, key) && !slices.Contains(list, capName) && !slices.Contains(list, "*") {
			return deny("bot %q may not use %s", botID, capName)
		}
	}
	return nil
}

// Offered 返回授权打开了的能力名（不看 Bot），按名字排序。
func (g *Grants) Offered(candidates []string) []string {
	var out []string
	for _, c := range candidates {
		if g.Allowed(c) {
			out = append(out, c)
		}
	}
	slices.Sort(out)
	return out
}

// JSON 返回授权的 JSON 文本（Grants 消息里发给云电脑）。
func (g *Grants) JSON() string {
	b, _ := json.Marshal(g)
	return string(b)
}

// Clone 深拷贝。
func (g *Grants) Clone() *Grants {
	var c Grants
	b, _ := json.Marshal(g)
	_ = json.Unmarshal(b, &c)
	return &c
}

// ---------------------------------------------------------------- 路径

// ExpandHome 把开头的 ~ 换成用户目录。
func ExpandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, p[1:])
		}
	}
	return p
}

// realPath 解析符号链接。路径不存在时，解析最深的已存在的上级目录，再接上剩下的部分。
func realPath(p string) (string, error) {
	p = filepath.Clean(p)
	rest := ""
	cur := p
	for {
		r, err := filepath.EvalSymlinks(cur)
		if err == nil {
			if rest == "" {
				return r, nil
			}
			return filepath.Join(r, rest), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return "", err
		}
		base := filepath.Base(cur)
		if rest == "" {
			rest = base
		} else {
			rest = filepath.Join(base, rest)
		}
		cur = parent
	}
}

// within 判断 p 是否在 root 里面（含 root 本身）。两者都应是解析过的绝对路径。
func within(root, p string) bool {
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		// 这两个系统默认大小写不敏感。
		root, p = strings.ToLower(root), strings.ToLower(p)
	}
	rel, err := filepath.Rel(root, p)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// ResolvePath 把调用参数里的路径解析成本机真实路径，并确认它在某个授权目录里。
// 相对路径相对第一个授权目录。write 为真时要求所在目录的模式是 rw。
// 符号链接先解析再判断，所以指向授权目录外面的链接会被拒绝。
func (g *Grants) ResolvePath(p string, write bool) (string, error) {
	if !g.Grants.Files.Allow || len(g.Grants.Files.Roots) == 0 {
		return "", deny("files are not granted on this device")
	}
	if p == "" {
		return "", deny("empty path")
	}
	p = ExpandHome(p)
	if !filepath.IsAbs(p) {
		p = filepath.Join(ExpandHome(g.Grants.Files.Roots[0].Path), p)
	}
	target, err := realPath(p)
	if err != nil {
		return "", deny("cannot resolve %s: %v", p, err)
	}
	inRO := false
	for _, r := range g.Grants.Files.Roots {
		rootReal, err := filepath.EvalSymlinks(filepath.Clean(ExpandHome(r.Path)))
		if err != nil || !within(rootReal, target) {
			continue
		}
		if !write || r.Mode == "rw" {
			return target, nil
		}
		inRO = true
	}
	if inRO {
		return "", deny("%s is in a read-only root", p)
	}
	return "", deny("%s is outside the granted folders", p)
}

// ResolveWorkdir 解析执行命令的目录：默认是授权的工作目录，传了 cwd 时必须在工作目录里面。
func (g *Grants) ResolveWorkdir(cwd string) (string, error) {
	wd := g.Grants.Exec.Workdir
	if !g.Grants.Exec.Allow || wd == "" {
		return "", deny("exec is not granted on this device")
	}
	wdReal, err := filepath.EvalSymlinks(filepath.Clean(ExpandHome(wd)))
	if err != nil {
		return "", deny("workdir %s is unavailable: %v", wd, err)
	}
	if cwd == "" {
		return wdReal, nil
	}
	cwd = ExpandHome(cwd)
	if !filepath.IsAbs(cwd) {
		cwd = filepath.Join(wdReal, cwd)
	}
	target, err := filepath.EvalSymlinks(filepath.Clean(cwd))
	if err != nil {
		return "", deny("cwd %s: %v", cwd, err)
	}
	if !within(wdReal, target) {
		return "", deny("cwd %s is outside the exec workdir", cwd)
	}
	return target, nil
}

// commandName 把一个命令写法化成可以比较的名字：取文件名、去掉 .exe、转小写。
func commandName(s string) string {
	s = strings.Trim(s, `"'`)
	s = filepath.Base(strings.ReplaceAll(s, `\`, "/"))
	s = strings.ToLower(s)
	for _, ext := range []string{".exe", ".cmd", ".bat", ".com"} {
		s = strings.TrimSuffix(s, ext)
	}
	return s
}

func (g *Grants) denySet() map[string]bool {
	m := map[string]bool{}
	for _, d := range DefaultExecDeny {
		m[commandName(d)] = true
	}
	for _, d := range g.Grants.Exec.Deny {
		m[commandName(d)] = true
	}
	return m
}

// CheckArgv 检查一条以参数数组给出的命令。resolved 是查 PATH 后的真实路径（可为空），
// 两个名字都要不在禁用列表里，以免用别名或链接绕过。
func (g *Grants) CheckArgv(argv []string, resolved string) error {
	if len(argv) == 0 {
		return deny("empty command")
	}
	ds := g.denySet()
	if ds[commandName(argv[0])] {
		return deny("command %q is denied on this device", commandName(argv[0]))
	}
	if resolved != "" {
		if real, err := filepath.EvalSymlinks(resolved); err == nil {
			resolved = real
		}
		if ds[commandName(resolved)] {
			return deny("command %q is denied on this device", commandName(resolved))
		}
	}
	return nil
}

// CheckShell 检查一条交给 shell 执行的命令行。按空白和 shell 运算符切开，
// 任何一个词是禁用的命令名都拒绝。这是尽力而为的检查，要严格控制请用参数数组。
func (g *Grants) CheckShell(line string) error {
	if strings.TrimSpace(line) == "" {
		return deny("empty command")
	}
	ds := g.denySet()
	f := func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || strings.ContainsRune(";|&()`$<>{}!", r)
	}
	for _, tok := range strings.FieldsFunc(line, f) {
		if ds[commandName(tok)] {
			return deny("command %q is denied on this device", commandName(tok))
		}
	}
	return nil
}
