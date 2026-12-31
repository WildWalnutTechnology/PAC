//go:build !darwin || !cgo

package screen

func PrepareShareDisplay(ShareIdentity, bool) {}

func DesktopState() string { return "" }

func NewDesktopUnlock(ShareIdentity) *DesktopUnlock { return nil }
