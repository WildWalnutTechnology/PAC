package relay

import (
	"errors"
	"net"
	"runtime"
	"syscall"
)

// offlineError marks a ticket request that never left this device. It keeps the
// user-visible text of the error it wraps.
type offlineError struct{ error }

func (e offlineError) Unwrap() error { return e.error }

// IsOffline reports a failure that needed no server: the name could not be looked
// up, or this device has no route or no interface. A refused, reset or timed out
// connection may be an overloaded server and never matches.
func IsOffline(err error) bool {
	var marked offlineError
	return errors.As(err, &marked) || noNetwork(err)
}

func noNetwork(err error) bool {
	var dns *net.DNSError
	if errors.As(err, &dns) {
		return true
	}
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return false
	}
	if runtime.GOOS == "windows" {
		// WSAENETDOWN and WSAENETUNREACH; Go's own constants are not Winsock's.
		return errno == 10050 || errno == 10051
	}
	return errno == syscall.ENETDOWN || errno == syscall.ENETUNREACH
}
