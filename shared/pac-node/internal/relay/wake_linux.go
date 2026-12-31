package relay

import (
	"os/signal"
	"syscall"
)

// ACO sends this only after a policy acknowledgement. Notify each worker
// separately so one signal wakes every offer, even during a ticket request.
func WatchPolicyChanges() (Wakeups, func()) {
	wake := newWakeups()
	for i := range wake {
		signal.Notify(wake[i], syscall.SIGUSR1)
	}
	return wake, func() {
		for _, ch := range wake {
			signal.Stop(ch)
		}
	}
}
