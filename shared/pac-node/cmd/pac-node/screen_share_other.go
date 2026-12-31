//go:build !darwin && !windows

package main

import (
	"context"
	"errors"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

var errShareBusy = screen.Errorf(screen.CodeShareBusy, "screen sharing requires macOS")

type shareSlot struct{ context.Context }

func claimShareSlot(context.Context, bool) (*shareSlot, error) {
	return nil, errors.New("screen sharing requires macOS")
}
func claimShareSlotTakeover(context.Context) (*shareSlot, error) {
	return nil, errors.New("screen sharing requires macOS")
}
func (*shareSlot) close()              {}
func (*shareSlot) bind(string) error   { return errors.New("screen sharing requires macOS") }
func (*shareSlot) primaryHolder() bool { return false }
func (*shareSlot) publish(string) bool { return false }
