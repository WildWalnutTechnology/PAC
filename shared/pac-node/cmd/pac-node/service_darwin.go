//go:build darwin

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// macOS 设备节点支持两种安装模式：
// 1. 默认（无需管理员权限）：按用户的 LaunchAgent，登录后启动、退出后 3 秒重启。
// 2. --system（需 sudo）：系统级 LaunchDaemon（/Library/LaunchDaemons），开机无需登录桌面即可自启，
//    默认以 sudo 前的本机用户身份运行，SSH 会话与更新保持该用户环境。
const (
	serviceLabel          = "com.personalagentcomputer.pac-node.device"
	systemDaemonPlistPath = "/Library/LaunchDaemons/" + serviceLabel + ".plist"
)

func userAgentPlistPath(home string) string {
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	return filepath.Join(home, "Library", "LaunchAgents", serviceLabel+".plist")
}

func xmlEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;").Replace(s)
}

func servicePlist(dir string, cfg serviceConfig) string {
	home := cfg.Home
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	logFile := filepath.Join(dir, "node.log")
	var identity strings.Builder
	if cfg.System && cfg.User != "" && cfg.User != "root" {
		fmt.Fprintf(&identity, "  <key>UserName</key>\n  <string>%s</string>\n", xmlEscape(cfg.User))
		if cfg.Group != "" {
			fmt.Fprintf(&identity, "  <key>GroupName</key>\n  <string>%s</string>\n", xmlEscape(cfg.Group))
		}
	}
	var userEnv strings.Builder
	if cfg.User != "" {
		fmt.Fprintf(&userEnv, "    <key>USER</key>\n    <string>%s</string>\n    <key>LOGNAME</key>\n    <string>%s</string>\n", xmlEscape(cfg.User), xmlEscape(cfg.User))
	}
	// 不带代理变量：节点到协调服务和中继的连接不能走代理。
	// ProcessType 不能用 Background 或 Adaptive：远程命令是节点的子进程，会继承后台优先级，CPU 慢数倍。
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>%s</string>
%s  <key>ProgramArguments</key>
  <array>
    <string>%s</string>
    <string>run</string>
    <string>--service</string>
    <string>--dir</string>
    <string>%s</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>%s</string>
%s    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>3</integer>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>%s</string>
  <key>StandardErrorPath</key>
  <string>%s</string>
</dict>
</plist>
`, serviceLabel, identity.String(), xmlEscape(nodeProgram(dir)), xmlEscape(dir), xmlEscape(home), userEnv.String(), xmlEscape(logFile), xmlEscape(logFile))
}

func launchDomainsFor(uid int) []string {
	return []string{fmt.Sprintf("gui/%d", uid), fmt.Sprintf("user/%d", uid)}
}

func checkServicePrereq(cfg serviceConfig) error {
	if cfg.System && os.Geteuid() != 0 {
		return errors.New("系统级安装需要管理员权限：请在命令前加 sudo 运行")
	}
	return nil
}

func checkUninstallPrereq(_ string, acct *nodeAccount) error {
	if os.Geteuid() != 0 && ((acct != nil && acct.ServiceMode == "system") || fileExists(systemDaemonPlistPath)) {
		return errors.New("这台设备安装的是系统级服务，卸载需要管理员权限：请在命令前加 sudo 运行")
	}
	return nil
}

func installService(dir string, cfg serviceConfig) (string, error) {
	if cfg.System {
		if err := os.MkdirAll(filepath.Dir(systemDaemonPlistPath), 0o755); err != nil {
			return "", err
		}
		if err := os.WriteFile(systemDaemonPlistPath, []byte(servicePlist(dir, cfg)), 0o644); err != nil {
			return "", err
		}
		_ = os.Chown(systemDaemonPlistPath, 0, 0)
		_ = exec.Command("/bin/launchctl", "bootout", "system/"+serviceLabel).Run()
		out, err := exec.Command("/bin/launchctl", "bootstrap", "system", systemDaemonPlistPath).CombinedOutput()
		if err != nil {
			return "", fmt.Errorf("launchctl bootstrap system: %v %s", err, strings.TrimSpace(string(out)))
		}
		return "已安装为 macOS 系统服务（LaunchDaemon）：断电或重启后无需登录桌面即可自动上线。", nil
	}
	path := userAgentPlistPath(cfg.Home)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(servicePlist(dir, cfg)), 0o644); err != nil {
		return "", err
	}
	var last error
	for i, domain := range launchDomainsFor(os.Getuid()) {
		out, err := exec.Command("/bin/launchctl", "bootstrap", domain, path).CombinedOutput()
		if err == nil {
			if i > 0 {
				return "这台 Mac 现在没有登录桌面：服务已经启动，重启后要登录一次桌面才会再启动（如需重启免登录自启，请加 sudo 和 --system 重装）。", nil
			}
			return "", nil
		}
		last = fmt.Errorf("launchctl bootstrap %s: %v %s", domain, err, strings.TrimSpace(string(out)))
	}
	return "", last
}

// removeService 可能由服务自己调用（设备被账户移除）：先删文件，bootout 会结束这个进程。
func removeService(_ string, cfg serviceConfig) {
	os.Remove(userAgentPlistPath(cfg.Home))
	if curHome, _ := os.UserHomeDir(); curHome != "" && curHome != cfg.Home {
		os.Remove(userAgentPlistPath(curHome))
	}
	uids := []int{os.Getuid()}
	if cfg.UID > 0 && cfg.UID != os.Getuid() {
		uids = append(uids, cfg.UID)
	}
	for _, uid := range uids {
		for _, domain := range launchDomainsFor(uid) {
			_ = exec.Command("/bin/launchctl", "bootout", domain+"/"+serviceLabel).Run()
		}
	}
	if os.Geteuid() == 0 {
		os.Remove(systemDaemonPlistPath)
		_ = exec.Command("/bin/launchctl", "bootout", "system/"+serviceLabel).Run()
	}
}

func superviseRun(_ context.Context, _ string, _ bool) (bool, error) { return false, nil }
