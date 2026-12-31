//go:build !darwin || !cgo

package screen

import (
	"runtime"
	"sync/atomic"
)

func StartJPEG444Probe() func() bool {
	if runtime.GOOS != "windows" {
		return nil
	}
	var available atomic.Bool
	go func() { available.Store(probePolledJPEG444()) }()
	return available.Load
}

func StartHEVCProbe() func() bool { return nil }

func StartHEVC444Probe() func() bool { return nil }

func StartHDRProbe() func() bool { return nil }
