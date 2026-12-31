//go:build !windows

package userenv

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"
)

const (
	envMarker   = "__PAC_NODE_ENV__"
	fallbackDir = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
)

var envName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)

// Load：pac-node 由 App 或 launchd 拉起时 PATH 很短，所以环境取自登录 shell（<shell> -l -c env）；
// 取不到时用起码的几项加一个常见的 PATH。
func Load() Env {
	home, _ := os.UserHomeDir()
	name := os.Getenv("USER")
	if u, err := user.Current(); err == nil {
		name = u.Username
		if home == "" {
			home = u.HomeDir
		}
	}
	ue := Env{Shell: resolveShell(name), Home: home}
	base := []string{"HOME=" + home, "USER=" + name, "LOGNAME=" + name, "SHELL=" + ue.Shell, "PATH=" + withFallbackPath(os.Getenv("PATH"))}
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if k == "LANG" || strings.HasPrefix(k, "LC_") || k == "TMPDIR" || k == "SSH_AUTH_SOCK" || k == "__CF_USER_TEXT_ENCODING" {
			base = append(base, kv)
		}
	}
	ue.Vars = base
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, ue.Shell, "-l", "-c", "echo "+envMarker+"; env")
	cmd.Env, cmd.Dir = base, home
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if env := parseEnv(out); err == nil && len(env) > 0 {
		ue.Vars = append(env, "SHELL="+ue.Shell)
	}
	return ue
}

// parseEnv 取标记行之后的 env 输出（之前的是 profile 脚本自己打印的东西）；不像 NAME= 开头的行是上一个值的续行。
func parseEnv(out []byte) []string {
	_, body, ok := bytes.Cut(out, []byte(envMarker+"\n"))
	if !ok {
		return nil
	}
	var env []string
	for _, line := range strings.Split(strings.TrimRight(string(body), "\n"), "\n") {
		if envName.MatchString(line) || len(env) == 0 {
			env = append(env, line)
		} else {
			env[len(env)-1] += "\n" + line
		}
	}
	keep := env[:0]
	hasPath := false
	for _, kv := range env {
		k, _, ok := strings.Cut(kv, "=")
		if !ok || k == "SHLVL" || k == "_" || k == "PWD" || k == "OLDPWD" {
			continue
		}
		hasPath = hasPath || k == "PATH"
		keep = append(keep, kv)
	}
	if !hasPath {
		return nil
	}
	return keep
}

func withFallbackPath(path string) string {
	dirs := filepath.SplitList(path)
	for _, d := range filepath.SplitList(fallbackDir) {
		found := false
		for _, have := range dirs {
			found = found || have == d
		}
		if !found {
			dirs = append(dirs, d)
		}
	}
	return strings.Join(dirs, string(filepath.ListSeparator))
}

// resolveShell：$SHELL，没有就查用户库（macOS 用 dscl，其余读 /etc/passwd），再没有用 /bin/sh。
func resolveShell(name string) string {
	usable := func(p string) bool {
		fi, err := os.Stat(p)
		return filepath.IsAbs(p) && err == nil && !fi.IsDir()
	}
	if sh := os.Getenv("SHELL"); usable(sh) {
		return sh
	}
	if runtime.GOOS == "darwin" {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		out, _ := exec.CommandContext(ctx, "dscl", ".", "-read", "/Users/"+name, "UserShell").Output()
		if sh := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(string(out)), "UserShell:")); usable(sh) {
			return sh
		}
	} else if b, err := os.ReadFile("/etc/passwd"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if f := strings.Split(line, ":"); len(f) >= 7 && f[0] == name && usable(f[6]) {
				return f[6]
			}
		}
	}
	return "/bin/sh"
}
