package grants

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"time"
)

// DefaultPath 是授权文件的默认位置：
// macOS ~/Library/Application Support/PAC/grants.json；
// Linux 以 root 运行或 /etc/pac-node/grants.json 已存在时用它，否则 ~/.config/pac-node/grants.json；
// Windows %AppData%\PAC\grants.json。
func DefaultPath() string {
	switch runtime.GOOS {
	case "darwin":
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, "Library", "Application Support", "PAC", "grants.json")
		}
	case "linux":
		const sys = "/etc/pac-node/grants.json"
		if os.Geteuid() == 0 {
			return sys
		}
		if _, err := os.Stat(sys); err == nil {
			return sys
		}
		if d, err := os.UserConfigDir(); err == nil {
			return filepath.Join(d, "pac-node", "grants.json")
		}
		return sys
	case "windows":
		if d, err := os.UserConfigDir(); err == nil {
			return filepath.Join(d, "PAC", "grants.json")
		}
	}
	return "grants.json"
}

// Store 读写授权文件。文件被别的进程（CLI、App）改了以后，下一次 Load 会读到新内容。
type Store struct {
	path string

	mu    sync.Mutex
	cur   *Grants
	mtime time.Time
	size  int64
	read  bool
}

// NewStore 打开 path 处的授权文件，path 为空时用 DefaultPath。
func NewStore(path string) *Store {
	if path == "" {
		path = DefaultPath()
	}
	return &Store{path: ExpandHome(path)}
}

// Path 返回文件路径。
func (s *Store) Path() string { return s.path }

// Load 返回当前授权。文件不存在时返回全部关闭的默认授权（version 0）。
// 文件内容坏了时返回错误，调用方应当按全部拒绝处理。
func (s *Store) Load() (*Grants, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked()
}

func (s *Store) loadLocked() (*Grants, error) {
	fi, err := os.Stat(s.path)
	if errors.Is(err, os.ErrNotExist) {
		s.cur, s.read = &Grants{}, true
		s.mtime, s.size = time.Time{}, -1
		return s.cur.Clone(), nil
	}
	if err != nil {
		return nil, err
	}
	if s.read && fi.ModTime().Equal(s.mtime) && fi.Size() == s.size {
		return s.cur.Clone(), nil
	}
	b, err := os.ReadFile(s.path)
	if err != nil {
		return nil, err
	}
	var g Grants
	if err := json.Unmarshal(b, &g); err != nil {
		return nil, fmt.Errorf("grants file %s: %w", s.path, err)
	}
	s.cur, s.read, s.mtime, s.size = &g, true, fi.ModTime(), fi.Size()
	return g.Clone(), nil
}

// Update 读最新内容，调用 fn 修改，版本号加一，原子写回（0600）。
func (s *Store) Update(fn func(g *Grants) error) (*Grants, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	g, err := s.loadLocked()
	if err != nil {
		return nil, err
	}
	if err := fn(g); err != nil {
		return nil, err
	}
	g.Version++
	g.Updated = time.Now().UTC().Format(time.RFC3339)
	if err := writeJSONAtomic(s.path, g, 0o600); err != nil {
		return nil, err
	}
	s.read = false
	return s.loadLocked()
}

// Watch 每 interval 查一次文件，版本或内容变了就调用 fn。直到 ctx 结束。
func (s *Store) Watch(ctx context.Context, interval time.Duration, fn func(*Grants)) {
	last, _ := s.Load()
	lastJSON := ""
	if last != nil {
		lastJSON = last.JSON()
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		g, err := s.Load()
		if err != nil {
			continue
		}
		if j := g.JSON(); j != lastJSON {
			lastJSON = j
			fn(g)
		}
	}
}

func writeJSONAtomic(path string, v any, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".grants-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil && runtime.GOOS != "windows" {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// ---------------------------------------------------------------- CLI 用的修改

// SetAllow 打开或关闭一项能力。name 可以是授权键（exec）或能力名（clipboard.write）。
// 打开 exec 需要先设置 workdir，打开 files 需要至少一个授权目录（否则打开了也用不了，这里只给提示，不报错）。
func SetAllow(g *Grants, name string, allow bool) error {
	s := &g.Grants
	switch name {
	case "system", "system.info":
		s.System.Allow = allow
	case "camera", "camera.capture":
		s.Camera.Allow = allow
	case "gpu", "gpu.status":
		s.GPU.Allow = allow
	case "exec":
		s.Exec.Allow = allow
	case "files", "file.list", "file.read":
		s.Files.Allow = allow
	case "file.write":
		// 写权限由目录的 rw 模式决定；关掉 file.write 等于把所有目录改成只读。
		if allow {
			s.Files.Allow = true
		} else {
			for i := range s.Files.Roots {
				s.Files.Roots[i].Mode = "ro"
			}
		}
	case "clipboard", "clipboard.read":
		s.Clipboard.Allow = allow
		if !allow {
			s.Clipboard.Write = false
		}
	case "clipboard.write":
		s.Clipboard.Write = allow
		if allow {
			s.Clipboard.Allow = true
		}
	case "notify":
		s.Notify.Allow = allow
	case "mic", "mic.record":
		s.Mic.Allow = allow
	case "screen", "screen.snapshot":
		s.Screen.Allow = allow
	case "forward", "forward.open":
		s.Forward.Allow = allow
	case "open_url":
		s.OpenURL.Allow = allow
	case "exec.gateway", "gateway":
		s.Exec.Gateway = allow
	case "terminal", "terminal.open":
		s.Exec.Terminal = allow
		if allow {
			s.Exec.Allow = true
		}
	default:
		return fmt.Errorf("unknown capability %q (known: %v and capability names like file.read)", name, Keys)
	}
	return nil
}

// AddRoot 加一个授权目录（已存在则更新模式）。路径必须存在。
func AddRoot(g *Grants, path, mode string) error {
	if mode != "ro" && mode != "rw" {
		return fmt.Errorf("mode must be ro or rw")
	}
	abs, err := filepath.Abs(ExpandHome(path))
	if err != nil {
		return err
	}
	fi, err := os.Stat(abs)
	if err != nil {
		return err
	}
	if !fi.IsDir() {
		return fmt.Errorf("%s is not a directory", abs)
	}
	for i, r := range g.Grants.Files.Roots {
		if filepath.Clean(ExpandHome(r.Path)) == abs {
			g.Grants.Files.Roots[i].Mode = mode
			g.Grants.Files.Allow = true
			return nil
		}
	}
	g.Grants.Files.Roots = append(g.Grants.Files.Roots, Root{Path: abs, Mode: mode})
	g.Grants.Files.Allow = true
	return nil
}

// RemoveRoot 去掉一个授权目录。
func RemoveRoot(g *Grants, path string) error {
	abs, err := filepath.Abs(ExpandHome(path))
	if err != nil {
		return err
	}
	n := len(g.Grants.Files.Roots)
	g.Grants.Files.Roots = slices.DeleteFunc(g.Grants.Files.Roots, func(r Root) bool {
		return filepath.Clean(ExpandHome(r.Path)) == abs
	})
	if len(g.Grants.Files.Roots) == n {
		return fmt.Errorf("%s is not a granted root", abs)
	}
	return nil
}

// SetWorkdir 设置 exec 的工作目录。路径必须存在。
func SetWorkdir(g *Grants, path string) error {
	abs, err := filepath.Abs(ExpandHome(path))
	if err != nil {
		return err
	}
	fi, err := os.Stat(abs)
	if err != nil {
		return err
	}
	if !fi.IsDir() {
		return fmt.Errorf("%s is not a directory", abs)
	}
	g.Grants.Exec.Workdir = abs
	return nil
}

// Widens 判断从 old 到 new 是否放宽了授权（新打开了能力、新加了目录、只读变读写、换了工作目录、移除了禁用命令）。
// 放宽需要本机确认：CLI 在本机执行就算确认。
func Widens(old, new *Grants) bool {
	if old.Paused && !new.Paused {
		// 恢复借出：只要有任何能力重新可用就算放宽。
		o := old.Clone()
		o.Paused = false
		if len(o.Offered(CapNames())) > 0 {
			return true
		}
	}
	if !new.Paused {
		for _, c := range CapNames() {
			if new.Allowed(c) && !old.Allowed(c) {
				return true
			}
		}
	}
	if (new.Grants.Exec.Gateway && !old.Grants.Exec.Gateway) || (new.Grants.Exec.Terminal && !old.Grants.Exec.Terminal) {
		return true
	}
	for _, p := range new.Grants.Forward.Ports {
		if !slices.Contains(old.Grants.Forward.Ports, p) {
			return true
		}
	}
	for bot, list := range new.ByBot {
		ol, ok := old.ByBot[bot]
		if !ok && len(old.ByBot) > 0 {
			return true
		}
		for _, c := range list {
			if ok && !slices.Contains(ol, c) {
				return true
			}
		}
	}
	if len(old.ByBot) > 0 && len(new.ByBot) == 0 {
		return true
	}
	if new.Grants.Exec.Workdir != old.Grants.Exec.Workdir && new.Grants.Exec.Workdir != "" {
		return true
	}
	for _, d := range old.Grants.Exec.Deny {
		if !slices.Contains(new.Grants.Exec.Deny, d) {
			return true
		}
	}
	for _, r := range new.Grants.Files.Roots {
		found := false
		for _, o := range old.Grants.Files.Roots {
			if o.Path == r.Path && (o.Mode == r.Mode || r.Mode == "ro") {
				found = true
			}
		}
		if !found {
			return true
		}
	}
	return false
}
