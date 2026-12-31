//go:build windows

package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"

	"golang.org/x/sys/windows/svc/mgr"
)

// appServiceNote 说明 Windows 上为什么不是开机即起。
const appServiceNote = "Windows can only start a service as this user with the user's password; the PAC service starts when this user signs in instead"

func appServiceInstall(spec appServiceSpec) error {
	m, err := mgr.Connect()
	if err != nil {
		return appServiceFail("needs_admin", "installing the service needs administrator rights")
	}
	_ = m.Disconnect()
	dir, err := os.MkdirTemp("", "pac-app-service")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	// schtasks 的 /XML 要 UTF-16（带 BOM）。
	units := utf16.Encode([]rune(appServiceTaskXML(spec)))
	b := []byte{0xff, 0xfe}
	for _, u := range units {
		b = append(b, byte(u), byte(u>>8))
	}
	file := filepath.Join(dir, "task.xml")
	if err := os.WriteFile(file, b, 0o600); err != nil {
		return err
	}
	_ = backgroundCommand(context.Background(), "schtasks.exe", "/End", "/TN", appServiceTask).Run()
	if out, err := backgroundCommand(context.Background(), "schtasks.exe", "/Create", "/TN", appServiceTask, "/XML", file, "/F").CombinedOutput(); err != nil {
		return appServiceFail("failed", "schtasks /Create: %v %s", err, strings.TrimSpace(string(out)))
	}
	// 这个用户正登录着时马上起；没登录时等他登录。
	_ = backgroundCommand(context.Background(), "schtasks.exe", "/Run", "/TN", appServiceTask).Run()
	return nil
}

func appServiceUninstall(_ string) error {
	if m, err := mgr.Connect(); err != nil {
		return appServiceFail("needs_admin", "removing the service needs administrator rights")
	} else {
		_ = m.Disconnect()
	}
	_ = backgroundCommand(context.Background(), "schtasks.exe", "/End", "/TN", appServiceTask).Run()
	if out, err := backgroundCommand(context.Background(), "schtasks.exe", "/Delete", "/TN", appServiceTask, "/F").CombinedOutput(); err != nil && appServiceStatus().Installed {
		return appServiceFail("failed", "schtasks /Delete: %v %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func appServiceStatus() appServiceState {
	st := appServiceState{OK: true, Supported: true, Mode: "logon", Name: appServiceTask, Note: appServiceNote}
	// Get-ScheduledTask 的 State 是不随系统语言变的枚举名。第二行是任务动作的命令行参数，用来找运行状态文件。
	out, err := backgroundCommand(context.Background(), "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
		"$t = Get-ScheduledTask -TaskName '"+appServiceTask+"' -ErrorAction SilentlyContinue; if ($t) { $t.State.ToString(); $t.Actions[0].Arguments } else { 'Missing' }").Output()
	if err != nil {
		return st
	}
	lines := strings.SplitN(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n", 2)
	state := strings.TrimSpace(lines[0])
	st.Installed = state != "" && state != "Missing"
	if st.Installed {
		st.JobState = state
		arguments := ""
		if len(lines) > 1 {
			arguments = lines[1]
		}
		applyAppServiceRuntime(&st, state == "Running", appServiceRuntimeLog(arguments))
	}
	return st
}
