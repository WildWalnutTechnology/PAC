// Package update 是设备节点换自己的程序：只装发布密钥签过名的版本，换之前先让新程序自检，
// 旧程序留着；新版本连着几次起不来就自己换回去。
//
// 文件都在程序旁边：
//
//	pac-node          正在用的程序
//	pac-node.new      刚收到、还没核对完的程序
//	pac-node.prev     上一个版本（回滚用）
//	update.json       这次更新的记录（Marker）
package update

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// ReleaseKeys 是发布密钥的公钥（Ed25519，base64）。清单的签名对上其中任意一把才算数；
// 换密钥时先把新公钥加进来发一版，再用新私钥签。私钥不在仓库里。
var ReleaseKeys = []string{
	"8BNRcVypZVAqremZLIg3kHyQ2acflDUXPQn3J+LemoE=",
}

// MaxProgramBytes 是一个程序最大多少字节（现在的大约 30 到 50 MB）。
const MaxProgramBytes = 300 << 20

// StartLimit 是新版本起来之后没撑到确认就退出的次数上限，到了就换回上一个版本。
const StartLimit = 3

// Manifest 是一个版本的清单：版本号和每个平台的程序的 SHA-256。签名签的是它的原始字节。
type Manifest struct {
	Version string            `json:"version"`
	Files   map[string]string `json:"files"`
}

// Marker 是 update.json。
type Marker struct {
	// Version 是换上去的版本，Previous 是换下来的。
	Version  string    `json:"version"`
	Previous string    `json:"previous"`
	At       time.Time `json:"at"`
	// State：pending 换好了还没确认；ok 新版本站住了；rolled-back 换回了上一个版本。
	State string `json:"state"`
	// Starts 是新版本启动了几次还没确认。
	Starts int    `json:"starts,omitempty"`
	Error  string `json:"error,omitempty"`
}

const (
	StatePending    = "pending"
	StateOK         = "ok"
	StateRolledBack = "rolled-back"
)

// Refusal 是有明确原因的拒绝，Code 给云电脑和 App 看。
type Refusal struct {
	Code string
	Msg  string
}

func (r *Refusal) Error() string { return r.Msg }

func refuse(code, format string, args ...any) error {
	return &Refusal{Code: code, Msg: fmt.Sprintf(format, args...)}
}

// AssetName 是某个平台的程序在清单和下载目录里的名字。
func AssetName(goos, goarch string) string {
	name := "pac-node-" + goos + "-" + goarch
	if goos == "windows" {
		name += ".exe"
	}
	return name
}

var versionRe = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$`)

// Compare 按 x.y.z[-后缀] 比较两个版本：带后缀的（开发版）比同号的正式版旧。认不出的版本最旧。
func Compare(a, b string) int {
	pa, pb := versionRe.FindStringSubmatch(a), versionRe.FindStringSubmatch(b)
	switch {
	case pa == nil && pb == nil:
		return 0
	case pa == nil:
		return -1
	case pb == nil:
		return 1
	}
	for i := 1; i <= 3; i++ {
		x, _ := strconv.Atoi(pa[i])
		y, _ := strconv.Atoi(pb[i])
		if x != y {
			if x < y {
				return -1
			}
			return 1
		}
	}
	switch {
	case pa[4] == pb[4]:
		return 0
	case pa[4] == "":
		return 1
	case pb[4] == "":
		return -1
	}
	return strings.Compare(pa[4], pb[4])
}

// VerifyManifest 核对签名并解析清单。sig 是 base64 的 Ed25519 签名（前后可以有空白）。
func VerifyManifest(raw, sig []byte) (*Manifest, error) {
	signature, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(sig)))
	if err != nil || len(signature) != ed25519.SignatureSize {
		return nil, refuse("bad_signature", "the release signature is not valid")
	}
	signed := false
	for _, k := range ReleaseKeys {
		pub, kerr := base64.StdEncoding.DecodeString(k)
		if kerr == nil && len(pub) == ed25519.PublicKeySize && ed25519.Verify(ed25519.PublicKey(pub), raw, signature) {
			signed = true
			break
		}
	}
	if !signed {
		return nil, refuse("bad_signature", "this release is not signed by PAC; nothing was installed")
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, refuse("bad_manifest", "the release manifest cannot be read: %v", err)
	}
	if versionRe.FindStringSubmatch(m.Version) == nil {
		return nil, refuse("bad_manifest", "the release manifest has no usable version")
	}
	return &m, nil
}

// Paths 是程序旁边的几个文件。
type Paths struct{ Program, New, Prev, Marker string }

func PathsFor(program string) Paths {
	return Paths{Program: program, New: program + ".new", Prev: program + ".prev", Marker: filepath.Join(filepath.Dir(program), "update.json")}
}

func ReadMarker(program string) *Marker {
	b, err := os.ReadFile(PathsFor(program).Marker)
	if err != nil {
		return nil
	}
	var m Marker
	if json.Unmarshal(b, &m) != nil || m.Version == "" {
		return nil
	}
	return &m
}

func writeMarker(program string, m *Marker) error {
	b, _ := json.MarshalIndent(m, "", "  ")
	path := PathsFor(program).Marker
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// Request 是一次更新。
type Request struct {
	// Program 是要换掉的程序（服务跑的那一份）。
	Program string
	// Current 是它现在的版本。
	Current      string
	GOOS, GOARCH string
	Manifest     *Manifest
	// Source 是新程序的字节流。
	Source io.Reader
	// SelfCheck 运行刚写下的程序，回它报的版本；程序跑不起来（坏文件、平台不对）在这里拦下。
	SelfCheck func(path string) (string, error)
	// AllowSame 为真时同一个版本也重装（只在本机手动运行时用）；更旧的版本总是拒绝。
	AllowSame bool
	Now       func() time.Time
}

// Apply 核对新程序、换上去、写下记录。正在跑的节点看到记录后自己退出，由系统服务拉起新版本。
func Apply(r Request) (*Marker, error) {
	m := r.Manifest
	switch c := Compare(m.Version, r.Current); {
	case c < 0:
		return nil, refuse("older", "version %s is older than the installed %s", m.Version, r.Current)
	case c == 0 && !r.AllowSame:
		return nil, refuse("up_to_date", "version %s is already installed", r.Current)
	}
	asset := AssetName(r.GOOS, r.GOARCH)
	want := strings.ToLower(strings.TrimSpace(m.Files[asset]))
	if len(want) != sha256.Size*2 {
		return nil, refuse("no_build", "version %s has no build for %s/%s", m.Version, r.GOOS, r.GOARCH)
	}
	p := PathsFor(r.Program)
	out, err := os.OpenFile(p.New, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return nil, err
	}
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, sum), io.LimitReader(r.Source, MaxProgramBytes+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil && n > MaxProgramBytes {
		err = refuse("too_large", "the program is larger than %d bytes", MaxProgramBytes)
	}
	if err == nil && hex.EncodeToString(sum.Sum(nil)) != want {
		err = refuse("checksum", "the program does not match the signed release (%d bytes received); nothing was installed", n)
	}
	if err == nil && r.SelfCheck != nil {
		got, serr := r.SelfCheck(p.New)
		switch {
		case serr != nil:
			err = refuse("self_check", "the new program does not run on this computer: %v", serr)
		case got != m.Version:
			err = refuse("self_check", "the new program reports version %q, the release says %q", got, m.Version)
		}
	}
	if err != nil {
		os.Remove(p.New)
		return nil, err
	}
	// 旧的上一版让位。Windows 上它可能还被守护进程占着，删不掉就挪开。
	if rerr := os.Remove(p.Prev); rerr != nil && !errors.Is(rerr, os.ErrNotExist) {
		os.Rename(p.Prev, fmt.Sprintf("%s.%d", p.Prev, time.Now().Unix()))
	}
	if err := os.Rename(p.Program, p.Prev); err != nil {
		os.Remove(p.New)
		return nil, err
	}
	if err := os.Rename(p.New, p.Program); err != nil {
		os.Rename(p.Prev, p.Program)
		os.Remove(p.New)
		return nil, err
	}
	now := time.Now
	if r.Now != nil {
		now = r.Now
	}
	marker := &Marker{Version: m.Version, Previous: r.Current, At: now().UTC(), State: StatePending}
	if err := writeMarker(r.Program, marker); err != nil {
		// 没有记录就没有自动回滚，宁可不换。
		os.Rename(p.Program, p.New)
		os.Rename(p.Prev, p.Program)
		os.Remove(p.New)
		return nil, err
	}
	return marker, nil
}

// Rollback 换回上一个版本。reason 写进记录。
func Rollback(program, reason string) (*Marker, error) {
	p := PathsFor(program)
	if _, err := os.Stat(p.Prev); err != nil {
		return nil, refuse("no_previous", "there is no previous version to go back to")
	}
	bad := program + ".bad"
	os.Remove(bad)
	if err := os.Rename(p.Program, bad); err != nil {
		return nil, err
	}
	if err := os.Rename(p.Prev, p.Program); err != nil {
		os.Rename(bad, p.Program)
		return nil, err
	}
	os.Remove(bad)
	m := ReadMarker(program)
	if m == nil {
		m = &Marker{At: time.Now().UTC()}
	}
	m.State, m.Error = StateRolledBack, reason
	return m, writeMarker(program, m)
}

// GuardStart 在节点启动的最前面调用。running 是这个进程的版本。
// 回 true 表示刚换回了上一个版本，这个进程应该马上退出，让系统服务拉起旧程序。
func GuardStart(program, running string, logf func(string, ...any)) bool {
	m := ReadMarker(program)
	if m == nil || m.State != StatePending || m.Version != running {
		return false
	}
	if m.Starts >= StartLimit {
		reason := fmt.Sprintf("version %s did not stay up after %d starts", m.Version, m.Starts)
		if _, err := Rollback(program, reason); err != nil {
			logf("update: %s, and going back failed: %v", reason, err)
			return false
		}
		logf("update: %s; went back to %s", reason, m.Previous)
		return true
	}
	m.Starts++
	if err := writeMarker(program, m); err != nil {
		logf("update: %v", err)
	}
	return false
}

// Confirm 在新版本站住之后调用：记成 ok，之后不再回滚。
func Confirm(program, running string) bool {
	m := ReadMarker(program)
	if m == nil || m.State != StatePending || m.Version != running {
		return false
	}
	m.State, m.Starts = StateOK, 0
	return writeMarker(program, m) == nil
}

// Superseded 说明磁盘上的程序已经不是这个进程的版本、这个进程该让位了：
// 换上了新版本还没重启，或者手动换回了上一个版本。
func Superseded(program, running string) *Marker {
	m := ReadMarker(program)
	if m == nil {
		return nil
	}
	if (m.State == StatePending && m.Version != running) || (m.State == StateRolledBack && m.Version == running) {
		return m
	}
	return nil
}
