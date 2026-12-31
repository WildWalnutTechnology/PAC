package main

import (
	"context"
	"errors"

	"github.com/wuzihuang/pac/pac-node/internal/direct"
	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
	"github.com/wuzihuang/pac/pac-node/internal/screenrtc"
)

func openManagedScreenRTC(ctx context.Context, helper string) (*remotescreen.H264Transport, func() error, error) {
	unavailable := errors.New("全球加速暂不可用。")
	if helper == "" {
		return nil, nil, unavailable
	}
	data, err := direct.RequestScreenRTC(ctx)
	if err != nil {
		return nil, nil, unavailable
	}
	defer clear(data)
	video, closeVideo, err := screenrtc.ManagedPublisher(ctx, helper, data, func(active context.Context) ([]byte, bool) {
		grant, err := direct.RequestScreenRTC(active)
		return grant, err != nil && !errors.Is(err, direct.ErrScreenRTCRevoked)
	})
	if err != nil {
		return nil, nil, unavailable
	}
	return video, closeVideo, nil
}
