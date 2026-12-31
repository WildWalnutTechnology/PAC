package channel

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/grants"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

// Cloud 是要连的云电脑。
type Cloud struct {
	Host    string `json:"host"`              // tailnet 主机名或 100.x 地址；跳板模式下是云电脑公网地址
	Port    int    `json:"port,omitempty"`    // 默认 22
	User    string `json:"user,omitempty"`    // 默认 pac
	HostKey string `json:"host_key"`          // 固定的主机公钥，authorized_keys 格式。对不上直接失败
	Channel string `json:"channel,omitempty"` // SSH 转发的目标，默认 127.0.0.1:3774
}

// Config 是 `pac-node device` 的配置文件。相对路径相对配置文件所在目录。
type Config struct {
	DeviceID     string       `json:"device_id"`
	Name         string       `json:"name"`
	StateDir     string       `json:"state_dir,omitempty"` // 默认：配置文件目录/state
	Route        tunnel.Route `json:"route"`
	Cloud        Cloud        `json:"cloud"`
	SSHKey       string       `json:"ssh_key"`               // 受限的 SSH 设备密钥（OpenSSH 私钥）
	SigningKey   string       `json:"signing_key"`           // Ed25519 设备签名密钥（PKCS#8 PEM）
	GrantsFile   string       `json:"grants_file,omitempty"` // 默认 grants.DefaultPath()
	HeartbeatSec int          `json:"heartbeat_sec,omitempty"`

	path string
}

// DefaultConfigPath 是配置文件的默认位置。
func DefaultConfigPath() string {
	switch runtime.GOOS {
	case "darwin":
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, "Library", "Application Support", "PAC", "node", "config.json")
		}
	case "linux":
		if os.Geteuid() == 0 {
			return "/etc/pac-node/config.json"
		}
	}
	if d, err := os.UserConfigDir(); err == nil {
		return filepath.Join(d, "pac-node", "config.json")
	}
	return "pac-node.json"
}

// LoadConfig 读配置。
func LoadConfig(path string) (*Config, error) {
	path = grants.ExpandHome(path)
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("config %s: %w", path, err)
	}
	c.path, _ = filepath.Abs(path)
	if c.Cloud.Port == 0 {
		c.Cloud.Port = 22
	}
	if c.Cloud.User == "" {
		c.Cloud.User = "pac"
	}
	if c.Cloud.Channel == "" {
		c.Cloud.Channel = "127.0.0.1:3774"
	}
	if c.StateDir == "" {
		c.StateDir = "state"
	}
	c.StateDir = c.Resolve(c.StateDir)
	c.SSHKey = c.Resolve(c.SSHKey)
	c.SigningKey = c.Resolve(c.SigningKey)
	if c.GrantsFile != "" {
		c.GrantsFile = c.Resolve(c.GrantsFile)
	}
	if c.Route.Hop != nil {
		c.Route.Hop.Key = c.Resolve(c.Route.Hop.Key)
	}
	if c.Route.Tsnet != nil {
		c.Route.Tsnet.StateDir = c.Resolve(c.Route.Tsnet.StateDir)
		if c.Route.Tsnet.AuthKeyFile != "" {
			c.Route.Tsnet.AuthKeyFile = c.Resolve(c.Route.Tsnet.AuthKeyFile)
		}
	}
	return &c, nil
}

// Path 返回配置文件路径。
func (c *Config) Path() string { return c.path }

// Resolve 把相对路径解析成相对配置文件目录的绝对路径。
func (c *Config) Resolve(p string) string {
	if p == "" {
		return ""
	}
	p = grants.ExpandHome(p)
	if filepath.IsAbs(p) || c.path == "" {
		return p
	}
	return filepath.Join(filepath.Dir(c.path), p)
}

// Validate 检查连得上云电脑所需的字段。
func (c *Config) Validate() error {
	switch {
	case c.DeviceID == "":
		return errors.New("config: device_id is empty (register the device first: pac-node keys --json)")
	case c.Cloud.Host == "":
		return errors.New("config: cloud.host is empty")
	case c.Cloud.HostKey == "":
		return errors.New("config: cloud.host_key is empty (the host key must be pinned)")
	case c.SSHKey == "" || c.SigningKey == "":
		return errors.New("config: ssh_key and signing_key are required")
	}
	return nil
}

// ---------------------------------------------------------------- 密钥

// GenerateKeys 在 dir 里生成 SSH 设备密钥（device_ssh_key、.pub）和签名密钥（signing_key）。
// 文件已存在且 force 为假时保留原来的。
func GenerateKeys(dir string, force bool) (sshKey, signKey string, err error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	sshKey = filepath.Join(dir, "device_ssh_key")
	signKey = filepath.Join(dir, "signing_key")
	if _, err := os.Stat(sshKey); err != nil || force {
		_, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return "", "", err
		}
		blk, err := ssh.MarshalPrivateKey(priv, "pac-node device")
		if err != nil {
			return "", "", err
		}
		if err := os.WriteFile(sshKey, pem.EncodeToMemory(blk), 0o600); err != nil {
			return "", "", err
		}
		signer, _ := ssh.NewSignerFromKey(priv)
		if err := os.WriteFile(sshKey+".pub", ssh.MarshalAuthorizedKey(signer.PublicKey()), 0o644); err != nil {
			return "", "", err
		}
	}
	if _, err := os.Stat(signKey); err != nil || force {
		_, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return "", "", err
		}
		der, err := x509.MarshalPKCS8PrivateKey(priv)
		if err != nil {
			return "", "", err
		}
		if err := os.WriteFile(signKey, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
			return "", "", err
		}
	}
	return sshKey, signKey, nil
}

// LoadSSHSigner 读 SSH 设备私钥。
func LoadSSHSigner(path string) (ssh.Signer, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return ssh.ParsePrivateKey(b)
}

// LoadSigningKey 读 Ed25519 签名私钥（PKCS#8 PEM）。
func LoadSigningKey(path string) (ed25519.PrivateKey, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	blk, _ := pem.Decode(b)
	if blk == nil {
		return nil, fmt.Errorf("%s: not PEM", path)
	}
	k, err := x509.ParsePKCS8PrivateKey(blk.Bytes)
	if err != nil {
		return nil, err
	}
	priv, ok := k.(ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("%s: not an Ed25519 key", path)
	}
	return priv, nil
}

// PublicKeys 返回登记设备要用的两把公钥：SSH 公钥（authorized_keys 一行）和签名公钥（原始 32 字节的 base64）。
func PublicKeys(c *Config) (sshPub, signPub string, err error) {
	s, err := LoadSSHSigner(c.SSHKey)
	if err != nil {
		return "", "", err
	}
	k, err := LoadSigningKey(c.SigningKey)
	if err != nil {
		return "", "", err
	}
	line := string(ssh.MarshalAuthorizedKey(s.PublicKey()))
	if len(line) > 0 && line[len(line)-1] == '\n' {
		line = line[:len(line)-1]
	}
	return line, base64.StdEncoding.EncodeToString(k.Public().(ed25519.PublicKey)), nil
}

// SaveConfig 把配置写回（相对路径按原样保存）。
func SaveConfig(path string, c *Config) error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o600)
}
