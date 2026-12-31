package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"

	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
)

var configureWindowsShare func(*remotescreen.System2, func() error)

// The protocol serializes input. Report a transition once per device type,
// never the key, pointer coordinates or clipboard contents. A transport
// approval alone cannot tell us whether Windows accepted a single event.
func recordWindowsInput(post func(screen.Event) error, record func(string)) func(screen.Event) error {
	var pointer, keyboard, rejected bool
	return func(e screen.Event) error {
		err := post(e)
		switch {
		case err != nil && !rejected:
			rejected = true
			record("share input: rejected")
		case err == nil && e.Kind == "mouse_down" && !pointer:
			pointer = true
			record("share input: pointer accepted")
		case err == nil && e.Kind == "key_down" && !keyboard:
			keyboard = true
			record("share input: keyboard accepted")
		}
		return err
	}
}

// Only these fixed synthetic probes may be dispatched to a worker process.
var windowsVideoProbes map[string]func() error
var startWindowsVideoProbes func(direct bool) (hevc, av1, highFPS func() bool)
var sshScreenSession = regexp.MustCompile(`^[a-f0-9]{8}\.[1-9][0-9]{0,9}$`)

// settleWindowsProbe: some cards allow only two encoder sessions, so a failure beside another
// session says nothing about the card. Keep what is known and do not cache that failure.
func settleWindowsProbe(ok, busy, known bool) (result, save bool) {
	if ok || !busy {
		return ok, true
	}
	return known, false
}

// dropMissingCodec: the H.264 probe can fail between `screen info` and the share, for example when
// other programs hold every encoder session. Start with JPEG then, as a failure during the share does.
func (a *shareArgs) dropMissingCodec(codecs []screen.VideoCodec) {
	if !containsCodec(codecs, a.codec) {
		a.codecSet = false
	}
}

// Windows PAC App records the paired device in node.json. It does not create the
// Mac gateway.json, and a caller-supplied id can never replace the local record.
//
// This is the whole authorization of a session, over SSH or a direct connection. It runs again
// before every frame and input. A direct session gets the fingerprint of the key that signed its
// ticket (internal/direct), so removing that key or any switch ends it exactly like an SSH one.
func windowsShareTarget(config, session, expected, fingerprint string) (string, error) {
	denied := errors.New("请在 Windows 设备上确认已配对，并允许此云电脑连接和共享屏幕。")
	if (!sshScreenSession.MatchString(session) && !directScreenSession(session)) || !filepath.IsAbs(config) || filepath.Base(config) != "screen.json" || fingerprint == "" {
		return "", denied
	}
	if err := screen.RequireOn(config); err != nil {
		return "", err
	}
	dir := filepath.Dir(config)
	record, err := os.ReadFile(filepath.Join(dir, "node.json"))
	var device struct {
		DeviceID      string `json:"deviceId"`
		CloudControl  bool   `json:"cloudControl"`
		ScreenControl bool   `json:"screenControl"`
	}
	if err != nil || json.Unmarshal(record, &device) != nil || !device.CloudControl || !device.ScreenControl ||
		!gatewayDeviceID.MatchString(device.DeviceID) || (expected != "" && device.DeviceID != expected) {
		return "", denied
	}
	sshConfig, err := sshd.LoadConfig(filepath.Join(dir, "ssh.json"))
	if err != nil || !sshConfig.Enabled {
		return "", denied
	}
	for _, entry := range sshConfig.Authorized {
		key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(entry.PublicKey))
		if err == nil && entry.Via == sshd.ViaTailnet && ssh.FingerprintSHA256(key) == fingerprint {
			return device.DeviceID, nil
		}
	}
	return "", denied
}
