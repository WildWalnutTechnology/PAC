package main

import (
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/wuzihuang/pac/pac-node/internal/sshd"
	"golang.org/x/crypto/ssh"
)

// shareTarget 是控制端证明里要绑定的设备 ID，按节点状态目录确认。查不到时为空，这次共享不能记住控制端。
func shareTarget(stateDir, claimed, fingerprint string) string {
	return stateShareTarget(stateDir, claimed, fingerprint)
}

// stateShareTarget 从节点状态目录确认设备 ID：ssh.json 开着并放行了这台云电脑（按 SSH 指纹），
// 设备 ID 取自 account.json（`pac-node run` 的安装）或 App 写的 gateway.json。经 SSH 传进来的值
// 只能用来挑选，不能代替这些文件。
func stateShareTarget(dir, claimed, fingerprint string) string {
	if dir == "" || fingerprint == "" {
		return ""
	}
	cfg, err := sshd.LoadConfig(filepath.Join(dir, "ssh.json"))
	if err != nil || !cfg.Enabled {
		return ""
	}
	allowed := false
	for _, entry := range cfg.Authorized {
		k, _, _, _, err := ssh.ParseAuthorizedKey([]byte(entry.PublicKey))
		if err == nil && ssh.FingerprintSHA256(k) == fingerprint {
			allowed = true
		}
	}
	if !allowed {
		return ""
	}
	id := ""
	if a, err := loadAccount(dir); err == nil {
		if !a.CloudControl {
			return ""
		}
		id = a.DeviceID
	} else if data, err := os.ReadFile(filepath.Join(dir, "gateway.json")); err == nil {
		var g struct {
			DeviceID string `json:"deviceId"`
		}
		if json.Unmarshal(data, &g) == nil {
			id = g.DeviceID
		}
	}
	if !gatewayDeviceID.MatchString(id) || (claimed != "" && claimed != id) {
		return ""
	}
	return id
}
