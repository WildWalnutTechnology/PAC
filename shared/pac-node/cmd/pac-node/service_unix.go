//go:build !darwin && !windows

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Linux：
//   - 系统级（--system 或 root 运行）：装进 /etc/systemd/system/pac-node-device.service（multi-user.target），
//     开机无需登录或 linger 即可启动；sudo 安装时默认以原用户运行。
//   - 用户级（普通用户）：装进 ~/.config/systemd/user/ 并尽量打开 linger；没有 systemd 时直接在后台启动。
const serviceUnit = "pac-node-device.service"

func systemUnitPath() string { return filepath.Join("/etc/systemd/system", serviceUnit) }

func userUnitPath(home string) string {
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	return filepath.Join(home, ".config", "systemd", "user", serviceUnit)
}

func unitQuote(s string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, `%`, `%%`).Replace(s) + `"`
}

func unitText(dir string, cfg serviceConfig) string {
	home := cfg.Home
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	target := "default.target"
	var identity strings.Builder
	if cfg.System {
		target = "multi-user.target"
		if cfg.User != "" && cfg.User != "root" {
			fmt.Fprintf(&identity, "User=%s\n", cfg.User)
			if cfg.Group != "" {
				fmt.Fprintf(&identity, "Group=%s\n", cfg.Group)
			}
		}
	}
	var envLines strings.Builder
	fmt.Fprintf(&envLines, "Environment=%s\n", unitQuote("HOME="+home))
	if cfg.User != "" {
		fmt.Fprintf(&envLines, "Environment=%s\n", unitQuote("USER="+cfg.User))
		fmt.Fprintf(&envLines, "Environment=%s\n", unitQuote("LOGNAME="+cfg.User))
	}
	logFile := filepath.Join(dir, "node.log")
	return fmt.Sprintf(`[Unit]
Description=PAC device node
After=network-online.target
Wants=network-online.target

[Service]
%sExecStart=%s run --service --dir %s
%sRestart=always
RestartSec=3
StandardOutput=append:%s
StandardError=append:%s

[Install]
WantedBy=%s
`, identity.String(), unitQuote(nodeProgram(dir)), unitQuote(dir), envLines.String(), logFile, logFile, target)
}

func systemctl(user bool, args ...string) error {
	if user {
		args = append([]string{"--user"}, args...)
	}
	out, err := exec.Command("systemctl", args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("systemctl %s: %v %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

func checkServicePrereq(cfg serviceConfig) error {
	if os.Geteuid() != 0 && cfg.UID != os.Geteuid() {
		return errors.New("用户服务只能以当前用户运行")
	}
	if !cfg.ExplicitSystem {
		return nil
	}
	if os.Geteuid() != 0 {
		return errors.New("系统级安装需要管理员权限：请在命令前加 sudo 运行")
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		return errors.New("系统级安装需要 systemd（未找到 systemctl）")
	}
	return nil
}

func checkUninstallPrereq(_ string, acct *nodeAccount) error {
	if os.Geteuid() != 0 && ((acct != nil && acct.ServiceMode == "system") || fileExists(systemUnitPath())) {
		return errors.New("这台设备安装的是系统级服务，卸载需要管理员权限：请在命令前加 sudo 运行")
	}
	return nil
}

func unitPath(cfg serviceConfig) string {
	if cfg.System {
		return systemUnitPath()
	}
	return userUnitPath(cfg.Home)
}

// Preserve the unit, its enablement and any local configuration on reinstall.
// A failed stop must not be followed by changing account.json or the binary.
func stopForInstall(dir string, cfg serviceConfig) error {
	path := filepath.Join(dir, "run.pid")
	if data, err := os.ReadFile(unitPath(cfg)); err == nil {
		want := "ExecStart=" + unitQuote(nodeProgram(dir)) + " run --service --dir " + unitQuote(dir)
		if !strings.Contains("\n"+string(data)+"\n", "\n"+want+"\n") {
			return errors.New("现有服务与安装目录不匹配，已保留原服务")
		}
		if fileExists(path) {
			return errors.New("同时找到系统服务和后台进程记录，未替换原服务")
		}
		return systemctl(!cfg.System, "stop", serviceUnit)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || pid <= 1 || pid == os.Getpid() {
		return errors.New("后台服务进程号无效")
	}
	// A stale pid file must never signal a different process. A background
	// service may still be loading its account before it acquires node.lock.
	cmdline := filepath.Join("/proc", strconv.Itoa(pid), "cmdline")
	want := strings.Join([]string{nodeProgram(dir), "run", "--service", "--dir", dir, ""}, "\x00")
	deadline := time.Now().Add(15 * time.Second)
	signalled := false
	for {
		data, err := os.ReadFile(cmdline)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if string(data) != want {
			return os.Remove(path)
		}
		if !signalled {
			if err := syscall.Kill(pid, syscall.SIGTERM); err != nil && !errors.Is(err, syscall.ESRCH) {
				return err
			}
			signalled = true
		}
		if time.Now().After(deadline) {
			return errors.New("原后台服务未能及时停止")
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func stopForUninstall(dir string, cfg serviceConfig) error {
	// A copied home directory can contain a stale PID. Verify both the
	// executable and the service directory before stopping a local process.
	if err := stopForInstall(dir, cfg); err != nil {
		return err
	}
	if path := unitPath(cfg); fileExists(path) {
		if err := systemctl(!cfg.System, "disable", serviceUnit); err != nil {
			return err
		}
		if err := os.Remove(path); err != nil {
			return err
		}
		return systemctl(!cfg.System, "daemon-reload")
	}
	return nil
}

// An SSH-only host can lack pkttyagent even when logind already reports
// Linger=yes. Don't prompt for privileges or infer boot settings from a failed
// request when we can read the actual state.
func enableUserLinger(user string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	state := func() string {
		out, err := exec.CommandContext(ctx, "loginctl", "--property=Linger", "show-user", "--", user).Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(out))
	}
	if state() == "Linger=yes" {
		return ""
	}
	err := exec.CommandContext(ctx, "loginctl", "--no-ask-password", "enable-linger", "--", user).Run()
	switch state() {
	case "Linger=yes":
		return ""
	case "Linger=no":
		return "尚未启用开机自启动。重启后请先登录，或运行 sudo loginctl enable-linger " + user + "。"
	default:
		if err != nil {
			return "无法确认开机自启动状态。重启后如未连接，请先登录或检查该用户的 linger 设置。"
		}
		return ""
	}
}

func installService(dir string, cfg serviceConfig) (string, error) {
	if cfg.Background {
		return startBackground(dir, cfg)
	}
	if fileExists(unitPath(cfg)) {
		return "", systemctl(!cfg.System, "start", serviceUnit)
	}
	if _, err := exec.LookPath("systemctl"); err == nil {
		system := cfg.System && os.Geteuid() == 0
		path := userUnitPath(cfg.Home)
		if system {
			path = systemUnitPath()
		}
		err := os.MkdirAll(filepath.Dir(path), 0o755)
		if err == nil {
			err = os.WriteFile(path, []byte(unitText(dir, cfg)), 0o644)
		}
		if err == nil {
			err = systemctl(!system, "daemon-reload")
		}
		if err == nil {
			err = systemctl(!system, "enable", "--now", serviceUnit)
		}
		if err == nil {
			if system {
				return "已安装为 systemd 系统服务：机器重启后无需用户登录即可自动上线。", nil
			}
			return enableUserLinger(cfg.User), nil
		}
		os.Remove(path)
		if cfg.ExplicitSystem {
			return "", err
		}
		fmt.Fprintf(os.Stderr, "systemd 服务没装上（%v），改为直接在后台运行。\n", err)
	} else if cfg.ExplicitSystem {
		return "", errors.New("系统级安装需要 systemd（未找到 systemctl）")
	}
	return startBackground(dir, cfg)
}

func startBackground(dir string, cfg serviceConfig) (string, error) {
	log, err := runLogFile(dir)
	if err != nil {
		return "", err
	}
	defer log.Close()
	cmd := exec.Command(nodeProgram(dir), "run", "--service", "--dir", dir)
	cmd.Stdout, cmd.Stderr = log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if os.Geteuid() == 0 && cfg.UID > 0 {
		cmd.SysProcAttr.Credential = &syscall.Credential{Uid: uint32(cfg.UID), Gid: uint32(cfg.GID)}
		cmd.Env = append(os.Environ(), "HOME="+cfg.Home, "USER="+cfg.User, "LOGNAME="+cfg.User)
	}
	if err := cmd.Start(); err != nil {
		return "", err
	}
	if err := writeFileAtomic(filepath.Join(dir, "run.pid"), []byte(strconv.Itoa(cmd.Process.Pid)+"\n"), 0o600); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return "", err
	}
	cmd.Process.Release()
	return "这台机器没有可用的 systemd：pac-node 已在后台运行，但重启后不会自动启动（重启后运行 " + nodeProgram(dir) + " run &）。", nil
}

// removeService 可能由服务自己调用（设备被账户移除）：先删文件，停服务会结束这个进程。
func removeService(dir string, cfg serviceConfig) {
	pidFile := filepath.Join(dir, "run.pid")
	if b, err := os.ReadFile(pidFile); err == nil {
		os.Remove(pidFile)
		if pid, _ := strconv.Atoi(strings.TrimSpace(string(b))); pid > 1 && pid != os.Getpid() {
			_ = syscall.Kill(pid, syscall.SIGTERM)
		}
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		return
	}
	userPaths := []string{userUnitPath(cfg.Home)}
	if curHome, _ := os.UserHomeDir(); curHome != "" && curHome != cfg.Home {
		userPaths = append(userPaths, userUnitPath(curHome))
	}
	for _, path := range userPaths {
		if _, err := os.Stat(path); err == nil {
			_ = systemctl(true, "disable", serviceUnit)
			os.Remove(path)
			_ = systemctl(true, "daemon-reload")
			_ = systemctl(true, "stop", serviceUnit)
			_ = systemctl(true, "reset-failed", serviceUnit)
		}
	}
	if os.Geteuid() == 0 {
		path := systemUnitPath()
		if _, err := os.Stat(path); err == nil {
			_ = systemctl(false, "disable", serviceUnit)
			os.Remove(path)
			_ = systemctl(false, "daemon-reload")
			_ = systemctl(false, "stop", serviceUnit)
			_ = systemctl(false, "reset-failed", serviceUnit)
		}
	}
}

func superviseRun(_ context.Context, _ string, _ bool) (bool, error) { return false, nil }
