package sshd

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/crypto/ssh"
)

// LoadOrCreateHostKey 读主机密钥（Ed25519，OpenSSH 格式），没有就生成；
// 公钥写在旁边的 path.pub 里（authorized_keys 格式，不带备注），App 拿去登记。
func LoadOrCreateHostKey(path string) (ssh.Signer, string, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		if b, err = createHostKey(path); err != nil {
			return nil, "", err
		}
	} else if err != nil {
		return nil, "", err
	}
	signer, err := ssh.ParsePrivateKey(b)
	if err != nil {
		return nil, "", fmt.Errorf("%s: %w", path, err)
	}
	if t := signer.PublicKey().Type(); t != ssh.KeyAlgoED25519 {
		return nil, "", fmt.Errorf("%s: host key must be ed25519, got %s", path, t)
	}
	line := ssh.MarshalAuthorizedKey(signer.PublicKey())
	if old, _ := os.ReadFile(path + ".pub"); !bytes.Equal(old, line) {
		if err := writeAtomic(path+".pub", line, 0o644); err != nil {
			return nil, "", err
		}
	}
	return signer, string(bytes.TrimSpace(line)), nil
}

func createHostKey(path string) ([]byte, error) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	block, err := ssh.MarshalPrivateKey(priv, "")
	if err != nil {
		return nil, err
	}
	b := pem.EncodeToMemory(block)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	return b, writeAtomic(path, b, 0o600)
}

func writeAtomic(path string, b []byte, mode os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, mode); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
