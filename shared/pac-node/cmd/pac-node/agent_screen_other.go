//go:build !linux

package main

import (
	"context"
	"errors"
	"os"

	"github.com/wuzihuang/pac/pac-node/internal/remotescreen"
)

func cmdAgentScreen(context.Context, []string) int {
	remotescreen.WriteError2(os.Stdout, errors.New("agent-screen streams the Agent 电脑 of a Linux cloud computer"))
	return 1
}
