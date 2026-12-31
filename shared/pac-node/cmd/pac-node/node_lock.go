package main

import (
	"errors"
	"path/filepath"
)

var errNodeBusy = errors.New("another device node is already running for this device")

func lockNodeState(stateDir string) (func(), error) {
	if stateDir == "" {
		return func() {}, nil
	}
	return lockNodeFile(filepath.Join(filepath.Dir(stateDir), "node.lock"))
}
