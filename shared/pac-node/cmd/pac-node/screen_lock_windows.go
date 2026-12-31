package main

import (
	"errors"

	"golang.org/x/sys/windows"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// Open with no sharing: competing commands fail immediately. No stale PID file after a crash.
func claimAgentScreen(path string) (func(), error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil,
		windows.OPEN_ALWAYS, windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		return nil, screen.Errorf(screen.CodeScreenBusy, "another Agent is using this screen")
	}
	if err != nil {
		return nil, err
	}
	return func() { windows.CloseHandle(handle) }, nil
}
