package sshd

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// No shell, user-provided network address or forwarded UDP port. Only this
// registered helper can send a fixed packet for a target enrolled locally.
var wakeSubsystem = regexp.MustCompile(`^pac-wake-v1/(tnd_[0-9a-f]{24})/(tnd_[0-9a-f]{24})$`)

type WakeGrant struct {
	Helper string `json:"helper"`
	Target string `json:"target"`
	MAC    string `json:"mac"`
}

func WakeGrantPath(dir, helper, target string) (string, error) {
	if helper == target || len(helper) != 28 || len(target) != 28 || !wakeSubsystem.MatchString("pac-wake-v1/"+helper+"/"+target) {
		return "", errors.New("设备 ID 无效或与代发设备重复")
	}
	return filepath.Join(dir, "wake-"+target+".json"), nil
}

func WakeAddress(address string) (net.HardwareAddr, error) {
	if len(address) == 12 {
		address = strings.Join([]string{address[:2], address[2:4], address[4:6], address[6:8], address[8:10], address[10:]}, ":")
	}
	mac, err := net.ParseMAC(address)
	if err != nil || len(mac) != 6 || mac[0]&1 != 0 || bytes.Equal(mac, make([]byte, 6)) {
		return nil, errors.New("请指定有效的单播 MAC 地址")
	}
	return mac, nil
}

func readWakeFile(path string, limit int64, dst any) bool {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return false
	}
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	st, err := file.Stat()
	if err != nil || !os.SameFile(info, st) {
		return false
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	return err == nil && int64(len(data)) <= limit && json.Unmarshal(data, dst) == nil
}

func localWakeTarget(dir, helper, target string) net.HardwareAddr {
	path, err := WakeGrantPath(dir, helper, target)
	var grant WakeGrant
	if err != nil || !readWakeFile(path, 512, &grant) || grant.Helper != helper || grant.Target != target {
		return nil
	}
	// Re-registration or a local control switch change invalidates a stored grant.
	var record struct {
		DeviceID     string `json:"deviceId"`
		CloudControl bool   `json:"cloudControl"`
	}
	name := "node.json"
	if _, err := os.Lstat(filepath.Join(dir, name)); os.IsNotExist(err) {
		name = "account.json"
	}
	if !readWakeFile(filepath.Join(dir, name), 256<<10, &record) || record.DeviceID != helper || !record.CloudControl {
		return nil
	}
	mac, _ := WakeAddress(grant.MAC)
	return mac
}

type wakeSender struct {
	mu   sync.Mutex
	next time.Time
	send func([]byte) error
}

func broadcastWake(packet []byte) error {
	c, err := net.DialUDP("udp4", nil, &net.UDPAddr{IP: net.IPv4bcast, Port: 9})
	if err != nil {
		return err
	}
	defer c.Close()
	if err := c.SetWriteDeadline(time.Now().Add(2 * time.Second)); err != nil {
		return err
	}
	n, err := c.Write(packet)
	if err == nil && n != len(packet) {
		return io.ErrShortWrite
	}
	return err
}

func (w *wakeSender) request(path string, authorize func(Config) bool, helper, target string) string {
	if !w.mu.TryLock() {
		return "rate-limited"
	}
	defer w.mu.Unlock()
	if time.Now().Before(w.next) {
		return "rate-limited"
	}
	mac := localWakeTarget(filepath.Dir(path), helper, target)
	if len(mac) != 6 {
		return "unavailable"
	}
	// Re-read the actual SSH grants even for a long-lived multiplexed connection.
	cfg, err := LoadConfig(path)
	if err != nil || !authorize(cfg) {
		return "unavailable"
	}
	w.next = time.Now().Add(5 * time.Second)
	packet := append(bytes.Repeat([]byte{0xff}, 6), bytes.Repeat(mac, 16)...)
	send := w.send
	if send == nil {
		send = broadcastWake
	}
	if send(packet) != nil {
		return "failed"
	}
	return "sent"
}

func (s *session) serveWake(request string) {
	ids := wakeSubsystem.FindStringSubmatch(request)
	c := s.c
	result := c.srv.wake.request(c.srv.Path, func(cfg Config) bool {
		return cfg.allows(c.via, c.tag, c.key)
	}, ids[1], ids[2])
	_, _ = io.WriteString(s.ch, result+"\n")
	s.finish(0)
}
