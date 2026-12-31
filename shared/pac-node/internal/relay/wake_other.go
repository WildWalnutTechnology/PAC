//go:build !linux

package relay

func WatchPolicyChanges() (Wakeups, func()) { return Wakeups{}, func() {} }
