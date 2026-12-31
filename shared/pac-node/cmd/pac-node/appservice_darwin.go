//go:build darwin

package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const legacyAppServiceLabel = "com.personalagentcomputer.pac-node.app"

type macAppService struct {
	dir       string
	launchctl func(...string) ([]byte, error)
	wait      func()
}

var systemAppService = macAppService{
	dir: "/Library/LaunchDaemons",
	launchctl: func(args ...string) ([]byte, error) {
		return exec.Command("/bin/launchctl", args...).CombinedOutput()
	},
	wait: func() { time.Sleep(500 * time.Millisecond) },
}

func appServiceInstall(spec appServiceSpec) error {
	if os.Geteuid() != 0 {
		return appServiceFail("needs_admin", "installing the system service needs administrator rights")
	}
	if err := os.MkdirAll(systemAppService.dir, 0o755); err != nil {
		return err
	}
	return systemAppService.change(spec.User, []byte(appServicePlist(spec)))
}

func appServiceUninstall(owner string) error {
	if os.Geteuid() != 0 {
		return appServiceFail("needs_admin", "removing the system service needs administrator rights")
	}
	return systemAppService.change(owner, nil)
}

func appServiceStatus() appServiceState {
	u, _ := user.Current()
	return systemAppService.status(u)
}

type appJob struct {
	label, path     string
	plist           []byte
	loaded, running bool
	state           string
	lastExit        *int
	owner, home     string
	args            []string
}

func (s macAppService) job(label string) appJob {
	j := appJob{label: label, path: filepath.Join(s.dir, label+".plist")}
	out, err := s.launchctl("print", "system/"+label)
	j.loaded = err == nil
	j.state, j.lastExit = launchdJobInfo(string(out))
	j.running = j.loaded && j.state == "running"
	fi, err := os.Lstat(j.path)
	if os.IsNotExist(err) && !j.loaded {
		return j
	}
	// A missing or invalid plist cannot establish ownership of a loaded job.
	j.plist = []byte{}
	if err != nil || !fi.Mode().IsRegular() {
		return j
	}
	b, err := os.ReadFile(j.path)
	if err != nil {
		return j
	}
	j.plist = b
	var p struct {
		Label, UserName, WorkingDirectory string
		ProgramArguments                  []string
	}
	convert := exec.Command("/usr/bin/plutil", "-convert", "json", "-o", "-", "-")
	convert.Stdin = bytes.NewReader(b)
	info, err := convert.Output()
	if err != nil || json.Unmarshal(info, &p) != nil || p.Label != label || p.UserName == "" || p.UserName == "root" {
		return j
	}
	a := p.ProgramArguments
	if len(a) < 7 || a[1] != "app-service" || a[2] != "run" || a[3] != "--log" || a[5] != "--" || a[6] != "up" {
		return j
	}
	j.owner, j.home, j.args = p.UserName, p.WorkingDirectory, a
	return j
}

// Only the user's standard PAC App installation may trigger automatic migration or cleanup.
func (j appJob) owned(u *user.User) bool {
	if u == nil || j.owner != u.Username || j.home != u.HomeDir || len(j.args) < 9 {
		return false
	}
	dir := filepath.Join(u.HomeDir, ".pac", "userdata", "pac", "device")
	if j.args[4] != filepath.Join(dir, "node.log") || j.args[7] != "--state-dir" || j.args[8] != filepath.Join(dir, "tsnet") {
		return false
	}
	if j.label == legacyAppServiceLabel {
		return j.args[0] == filepath.Join(dir, "bin", "pac-node")
	}
	return filepath.IsAbs(j.args[0]) && strings.HasSuffix(j.args[0], ".app/Contents/Resources/pac/Pac")
}

func (s macAppService) status(u *user.User) appServiceState {
	current, legacy := s.job(appServiceLabel), s.job(legacyAppServiceLabel)
	st := appServiceState{
		OK: true, Supported: true, Mode: "daemon", Name: appServiceLabel,
		Installed: current.plist != nil || legacy.plist != nil,
		Legacy:    legacy.plist != nil, LegacyOwned: current.plist == nil && legacy.owned(u),
		CurrentOwned: legacy.plist == nil && current.owned(u),
	}
	active := current
	if current.plist == nil && legacy.plist != nil {
		active = legacy
	}
	if active.plist != nil {
		st.JobState = active.state
		st.LastExitCode = active.lastExit
		logPath := ""
		if len(active.args) > 4 {
			logPath = active.args[4]
		}
		applyAppServiceRuntime(&st, active.running, logPath)
		if len(active.args) > 0 {
			if _, err := os.Stat(active.args[0]); err != nil {
				st.ProgramMissing = true
			} else if current.owned(u) {
				st.StaleProgram = !sameProgram(active.args[0], currentExecutable())
			}
		}
	}
	return st
}

func currentExecutable() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		return real
	}
	return exe
}

func (s macAppService) stop(j appJob) error {
	if !j.loaded {
		return nil
	}
	target := "system/" + j.label
	if _, err := s.launchctl("bootout", target); err != nil {
		return appServiceFail("failed", "could not unload the previous PAC service: %v", err)
	}
	// The two labels differ, so launchd cannot prevent a double start for us.
	for i := 0; i < 10; i++ {
		if _, err := s.launchctl("print", target); err != nil {
			return nil
		}
		s.wait()
	}
	return appServiceFail("failed", "could not stop the previous PAC service")
}

func (s macAppService) start(path string) error {
	return retryBootstrap(func() ([]byte, error) {
		return s.launchctl("bootstrap", "system", path)
	}, s.wait)
}

func saveAppPlist(path string, data []byte) error {
	if data == nil {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".pac-service-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(0o644)
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// Keep the old plist until the replacement is registered. A failed migration must leave
// the previously loaded service able to start even when no one is signed in.
func (s macAppService) change(owner string, next []byte) error {
	current, legacy := s.job(appServiceLabel), s.job(legacyAppServiceLabel)
	for _, j := range []appJob{current, legacy} {
		if j.plist != nil && (j.owner == "" || (owner != "" && owner != j.owner)) {
			return appServiceFail("not_owned", "this PAC service belongs to another account or could not be verified")
		}
	}
	if err := s.stop(legacy); err != nil {
		return err
	}
	if err := s.stop(current); err != nil {
		return err
	}
	restore := func(cause error) error {
		if next != nil {
			if err := s.stop(s.job(appServiceLabel)); err != nil {
				return errors.Join(cause, err)
			}
		}
		if err := saveAppPlist(current.path, current.plist); err != nil {
			return errors.Join(cause, err)
		}
		if current.loaded {
			return errors.Join(cause, s.start(current.path))
		}
		if legacy.loaded {
			return errors.Join(cause, s.start(legacy.path))
		}
		return cause
	}
	if err := saveAppPlist(current.path, next); err != nil {
		return restore(err)
	}
	if next != nil {
		if err := s.start(current.path); err != nil {
			return restore(err)
		}
		// A successful bootstrap can still refer to an executable launchd cannot run.
		for i := 0; i < 10; i++ {
			out, err := s.launchctl("print", "system/"+appServiceLabel)
			if err == nil && launchdRunning(string(out)) {
				break
			}
			if i == 9 {
				return restore(appServiceFail("failed", "the PAC service did not start"))
			}
			s.wait()
		}
	}
	if legacy.plist != nil {
		if err := os.Remove(legacy.path); err != nil {
			return restore(err)
		}
	}
	return nil
}

// retryBootstrap：bootout 返回时旧进程可能还在收场，紧接着的 bootstrap 会报
// 「Bootstrap failed: 5: Input/output error」。隔半秒重试，最多 10 次；最后一次的错误原样报出。
func retryBootstrap(bootstrap func() ([]byte, error), wait func()) error {
	var out []byte
	var err error
	for i := 0; i < 10; i++ {
		if i > 0 {
			wait()
		}
		if out, err = bootstrap(); err == nil {
			return nil
		}
	}
	return appServiceFail("failed", "launchctl bootstrap system: %v %s", err, strings.TrimSpace(string(out)))
}

// launchdRunning 读 launchctl print 的 state 行。
func launchdRunning(out string) bool {
	state, _ := launchdJobInfo(out)
	return state == "running"
}

// launchdJobInfo 读 launchctl print 的 state 和 last exit code 行。
func launchdJobInfo(out string) (string, *int) {
	var state string
	var lastExit *int
	jobIndent := -1
	for _, line := range strings.Split(out, "\n") {
		k, v, ok := strings.Cut(line, "=")
		if !ok || strings.HasPrefix(k, "system/") {
			continue
		}
		// launchctl 的 resource/jetsam coalition 也有 state = active，只读任务本层。
		indent := len(k) - len(strings.TrimLeft(k, " \t"))
		if jobIndent < 0 {
			jobIndent = indent
		}
		if indent != jobIndent {
			continue
		}
		switch strings.TrimSpace(k) {
		case "state":
			state = strings.TrimSpace(v)
		case "last exit code":
			code, _, _ := strings.Cut(strings.TrimSpace(v), ":")
			if n, err := strconv.Atoi(strings.TrimSpace(code)); err == nil {
				lastExit = &n
			}
		}
	}
	return state, lastExit
}
