//go:build !darwin && !linux && !windows

package caps

func totalMemory() uint64 { return 0 }
