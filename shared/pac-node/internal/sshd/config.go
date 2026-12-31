// Package sshd 是设备节点里的 SSH 服务端：云电脑的 Agent 用 ssh 控制这台设备。
// 放行谁由 App 写的文件决定。直连的云电脑从私网地址进来，对端是谁由私网（WhoIs）认定；
// 开了隐私网关的云电脑从它专用的本机 Unix 套接字进来（gateway.go），对端是谁由套接字认定。
package sshd

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"

	"golang.org/x/crypto/ssh"
)

// 一台云电脑从哪条路进来。两条路互不通用：名单里写着走隐私网关的云电脑，从私网来不放行，反过来也一样。
const (
	ViaTailnet = "tailnet"
	ViaGateway = "gateway"
)

// Authorized 是一台被放行的云电脑：它是谁（标签）、从哪条路来、它的设备访问公钥，三样都要对上。
type Authorized struct {
	Tag       string `json:"tag"`
	PublicKey string `json:"publicKey"`
	Name      string `json:"name,omitempty"`
	// Via 不写就是私网。
	Via string `json:"via,omitempty"`

	key []byte
}

// Config 是 App 写的文件内容。
type Config struct {
	Enabled    bool         `json:"enabled"`
	Authorized []Authorized `json:"authorized"`
}

// LoadConfig 读文件；文件不存在时返回关闭的空配置。
func LoadConfig(path string) (Config, error) {
	var c Config
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	for i := range c.Authorized {
		a := &c.Authorized[i]
		if !strings.HasPrefix(a.Tag, "tag:cc-") {
			return c, fmt.Errorf("ssh: %q is not a cloud computer tag", a.Tag)
		}
		k, _, _, _, err := ssh.ParseAuthorizedKey([]byte(a.PublicKey))
		if err != nil {
			return c, fmt.Errorf("ssh: public key of %s: %w", a.Tag, err)
		}
		a.key = k.Marshal()
		switch a.Via {
		case "":
			a.Via = ViaTailnet
		case ViaTailnet, ViaGateway:
		default:
			return c, fmt.Errorf("ssh: %s: unknown via %q", a.Tag, a.Via)
		}
	}
	return c, nil
}

// forTags 是从 via 这条路来、带着这些标签的对端在名单里的项。
func (c Config) forTags(via string, tags []string) []Authorized {
	var out []Authorized
	for _, a := range c.Authorized {
		if a.Via != via {
			continue
		}
		for _, t := range tags {
			if a.Tag == t {
				out = append(out, a)
				break
			}
		}
	}
	return out
}

func (c Config) allows(via, tag string, key []byte) bool {
	if !c.Enabled {
		return false
	}
	for _, a := range c.Authorized {
		if a.Via == via && a.Tag == tag && bytes.Equal(a.key, key) {
			return true
		}
	}
	return false
}
