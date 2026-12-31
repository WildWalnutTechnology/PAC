package screen

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"
)

// Config 是 App 写的开关文件（放在 ssh.json 旁边的 screen.json）：「允许云电脑查看屏幕并操作键鼠」。
type Config struct {
	Enabled bool `json:"enabled"`
}

// LoadConfig 读开关；没有路径、文件不存在都是关。写坏的文件是错（也按关处理）。
func LoadConfig(path string) (Config, error) {
	var c Config
	if path == "" {
		return c, nil
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return Config{}, fmt.Errorf("%s: %w", path, err)
	}
	return c, nil
}

// RequireOn 在开关关着时返回 screen_control_off。每次截屏、每一步输入之前都查。
func RequireOn(path string) error {
	c, err := LoadConfig(path)
	if err != nil || !c.Enabled {
		return Errorf(CodeOff, "screen control is off on this device: the user has not turned on 「允许云电脑查看屏幕并操作键鼠」 in PAC (设置 · 网络)")
	}
	return nil
}

// UseGap：同一条连接隔了这么久再用，算新的一轮，再提醒一次。
const UseGap = 5 * time.Minute

type useStamp struct {
	Conn string `json:"conn"`
	Time string `json:"time"`
}

// FirstUse 记下这次使用，并说这是不是新的一轮（换了连接，或者隔了 UseGap）：是的话该在设备上提醒一次。
func FirstUse(stampPath, conn string, now time.Time) bool {
	if stampPath == "" {
		return false
	}
	var last useStamp
	first := true
	if b, err := os.ReadFile(stampPath); err == nil && json.Unmarshal(b, &last) == nil {
		if at, err := time.Parse(time.RFC3339, last.Time); err == nil {
			first = last.Conn != conn || now.Sub(at) > UseGap || now.Before(at)
		}
	}
	b, _ := json.Marshal(useStamp{Conn: conn, Time: now.UTC().Format(time.RFC3339)})
	os.WriteFile(stampPath, append(b, '\n'), 0o600)
	return first
}
