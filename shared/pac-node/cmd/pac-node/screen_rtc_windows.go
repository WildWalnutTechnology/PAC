package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
)

// The App and its service copy use identical, sibling resource layouts.
// No environment, PATH or viewer-supplied overrides are accepted.
func screenRTCHelper(program string) string {
	if runtime.GOARCH != "amd64" || !filepath.IsAbs(program) || strings.HasPrefix(program, `\\`) {
		return ""
	}
	base := filepath.Dir(program)
	// App-managed service copies may be in use while being replaced or removed.
	if _, err := os.Lstat(filepath.Join(base, "rtc.disabled")); !os.IsNotExist(err) {
		return ""
	}
	helper := filepath.Join(base, "rtc", "pac-screen-volc.exe")
	for _, name := range []string{"pac-screen-volc.exe", "VolcEngineRTC.dll", "RTCFFmpeg.dll", "openh264-4.dll"} {
		info, err := os.Lstat(filepath.Join(filepath.Dir(helper), name))
		if err != nil || !info.Mode().IsRegular() {
			return ""
		}
	}
	return helper
}

func init() {
	openScreenRTC = func(ctx context.Context) (*remotescreen.H264Transport, func() error, error) {
		program, _ := os.Executable()
		return openManagedScreenRTC(ctx, screenRTCHelper(program))
	}
}
