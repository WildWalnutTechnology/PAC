package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screenrtc"
)

// A locally configured helper or the helper in the running PAC App bundle.
// Never search PATH or accept a path from the direct viewer or RTC issuer.
func screenRTCHelper() string {
	helper := os.Getenv("PAC_SCREEN_VOLC_HELPER")
	if helper == "" {
		program, err := os.Executable()
		if err != nil {
			return ""
		}
		dir := filepath.Dir(program)
		contents := filepath.Dir(filepath.Dir(dir))
		if filepath.Base(contents) != "Contents" || dir != filepath.Join(contents, "Resources", "pac") {
			return ""
		}
		helper = filepath.Join(contents, "Helpers", "pac-screen-volc")
	}
	info, err := os.Lstat(helper)
	if !filepath.IsAbs(helper) || err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 || info.Mode().Perm()&0022 != 0 {
		return ""
	}
	return helper
}

func init() {
	openScreenRTC = func(ctx context.Context) (*remotescreen.H264Transport, func() error, error) {
		helper, socket := screenRTCHelper(), os.Getenv("PAC_SCREEN_VOLC_SOCKET")
		unavailable := errors.New("全球加速暂不可用。")
		if helper == "" {
			return nil, nil, unavailable
		}
		if socket != "" {
			// Retain the explicit, owner-only lab issuer. No network fallback.
			video, closeVideo, err := screenrtc.LocalPublisher(ctx, helper, socket)
			if err != nil {
				return nil, nil, unavailable
			}
			return video, closeVideo, nil
		}
		return openManagedScreenRTC(ctx, helper)
	}
}
