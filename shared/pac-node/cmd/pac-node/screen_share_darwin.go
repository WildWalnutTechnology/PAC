package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

var errShareBusy = screen.Errorf(screen.CodeShareBusy, "这台 Mac 已经有屏幕共享请求或会话。")

const (
	// The old session may spend about 5 seconds on its folder, sound, displays and last message.
	// Giving up sooner would leave nobody connected.
	shareTakeoverTimeout  = 10 * time.Second
	shareTakeoverPoll     = 25 * time.Millisecond
	shareTakeoverWatch    = 40 * time.Millisecond
	shareOwnerTokenLength = 16
)

func openShareLock(name string) (*os.File, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(cache, "com.personalagentcomputer.pac-node")
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
	if err != nil {
		return nil, err
	}
	var stat unix.Stat_t
	if err := unix.Fstat(int(f.Fd()), &stat); err != nil || stat.Mode&unix.S_IFMT != unix.S_IFREG || stat.Uid != uint32(os.Geteuid()) || stat.Mode&0077 != 0 || stat.Nlink != 1 {
		f.Close()
		return nil, errors.New("屏幕共享锁文件无效。")
	}
	return f, nil
}

func exclusiveShare(f *os.File) error {
	err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB)
	if errors.Is(err, unix.EWOULDBLOCK) {
		return errShareBusy
	}
	return err
}

// A second process may only view. It must prove the same controller, SSH peer and
// target after the primary stream is approved. A fresh nonce bounds it to this session.
type shareSlot struct {
	context.Context
	cancel   context.CancelCauseFunc
	stopSig  context.CancelFunc
	primary  *os.File
	preview  *os.File
	owner    *os.File
	takeover *os.File
	done     chan struct{}
}

func newShareSlot(parent context.Context, primary *os.File) *shareSlot {
	sigCtx, stopSig := signal.NotifyContext(parent, syscall.SIGHUP)
	ctx, cancel := context.WithCancelCause(sigCtx)
	return &shareSlot{Context: ctx, cancel: cancel, stopSig: stopSig, primary: primary}
}

func newOwnerToken() ([shareOwnerTokenLength]byte, error) {
	var token [shareOwnerTokenLength]byte
	if _, err := rand.Read(token[:]); err != nil {
		return token, err
	}
	if token == ([shareOwnerTokenLength]byte{}) {
		token[0] = 1
	}
	return token, nil
}

func (s *shareSlot) activatePrimary(owner, takeover *os.File) error {
	if err := s.primary.Truncate(0); err != nil {
		return err
	}
	token, err := newOwnerToken()
	if err != nil {
		return err
	}
	if err := owner.Truncate(0); err != nil {
		return err
	}
	if _, err := owner.WriteAt(token[:], 0); err != nil {
		return err
	}
	if err := takeover.Truncate(0); err != nil {
		return err
	}
	s.owner = owner
	s.takeover = takeover
	s.done = make(chan struct{})
	go func() {
		defer close(s.done)
		ticker := time.NewTicker(shareTakeoverWatch)
		defer ticker.Stop()
		var requested [shareOwnerTokenLength]byte
		for {
			select {
			case <-s.Done():
				return
			case <-ticker.C:
				n, err := s.takeover.ReadAt(requested[:], 0)
				if err == nil && n == len(requested) && requested == token {
					s.cancel(screen.ErrShareReplaced)
					return
				}
			}
		}
	}()
	return nil
}

func claimShareSlot(parent context.Context, view bool) (*shareSlot, error) {
	primary, err := openShareLock("screen-share.lock")
	if err != nil {
		return nil, err
	}
	slot := newShareSlot(parent, primary)
	err = exclusiveShare(primary)
	if err == nil {
		var owner, takeover *os.File
		owner, err = openShareLock("screen-share.owner")
		if err == nil {
			takeover, err = openShareLock("screen-share.takeover")
		}
		if err == nil {
			err = slot.activatePrimary(owner, takeover)
		}
		if err != nil {
			if takeover != nil && slot.takeover == nil {
				takeover.Close()
			}
			if owner != nil && slot.owner == nil {
				owner.Close()
			}
		}
	} else if view && errors.Is(err, errShareBusy) {
		slot.preview, err = openShareLock("screen-view.lock")
		if err == nil {
			err = exclusiveShare(slot.preview)
		}
	}
	if err != nil {
		slot.close()
		return nil, err
	}
	return slot, nil
}

func acquireShareFileLock(ctx context.Context, f *os.File, deadline time.Time) error {
	for {
		err := exclusiveShare(f)
		if err == nil {
			return nil
		}
		if !errors.Is(err, errShareBusy) {
			return err
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return errShareBusy
		}
		timer := time.NewTimer(min(shareTakeoverPoll, remaining))
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

func claimShareSlotTakeover(parent context.Context) (*shareSlot, error) {
	preempt, err := openShareLock("screen-share.preempt.lock")
	if err != nil {
		return nil, err
	}
	defer preempt.Close()
	if err := acquireShareFileLock(parent, preempt, time.Now().Add(shareTakeoverTimeout)); err != nil {
		return nil, err
	}
	// Waiting behind another takeover must not use up the old session's time to end.
	deadline := time.Now().Add(shareTakeoverTimeout)
	primary, err := openShareLock("screen-share.lock")
	if err != nil {
		return nil, err
	}
	owner, err := openShareLock("screen-share.owner")
	if err != nil {
		primary.Close()
		return nil, err
	}
	takeover, err := openShareLock("screen-share.takeover")
	if err != nil {
		owner.Close()
		primary.Close()
		return nil, err
	}
	for {
		err = exclusiveShare(primary)
		if err == nil {
			slot := newShareSlot(parent, primary)
			if err := slot.activatePrimary(owner, takeover); err != nil {
				if slot.takeover == nil {
					takeover.Close()
				}
				if slot.owner == nil {
					owner.Close()
				}
				slot.close()
				return nil, err
			}
			return slot, nil
		}
		if !errors.Is(err, errShareBusy) {
			takeover.Close()
			owner.Close()
			primary.Close()
			return nil, err
		}
		var incumbent [shareOwnerTokenLength]byte
		if n, rerr := owner.ReadAt(incumbent[:], 0); rerr == nil && n == len(incumbent) && incumbent != ([shareOwnerTokenLength]byte{}) {
			_, _ = takeover.WriteAt(incumbent[:], 0)
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			takeover.Close()
			owner.Close()
			primary.Close()
			return nil, errShareBusy
		}
		timer := time.NewTimer(min(shareTakeoverPoll, remaining))
		select {
		case <-parent.Done():
			timer.Stop()
			takeover.Close()
			owner.Close()
			primary.Close()
			return nil, parent.Err()
		case <-timer.C:
		}
	}
}

func (s *shareSlot) close() {
	s.cancel(nil)
	s.stopSig()
	if s.done != nil {
		<-s.done
	}
	if s.takeover != nil {
		s.takeover.Close()
	}
	if s.owner != nil {
		_ = s.owner.Truncate(0)
		s.owner.Close()
	}
	if s.preview != nil {
		s.preview.Close()
	}
	s.primary.Close()
}

// primaryHolder is false for a companion view, which ends together with the primary session.
func (s *shareSlot) primaryHolder() bool { return s.preview == nil }

func (s *shareSlot) publish(id string) bool {
	if s.preview != nil || len(id) != 64 {
		return false
	}
	record := make([]byte, 80)
	copy(record, id)
	if _, err := rand.Read(record[64:]); err != nil {
		return false
	}
	_, err := s.primary.WriteAt(record, 0)
	return err == nil
}

func (s *shareSlot) bind(id string) error {
	if s.preview == nil {
		return nil
	}
	if len(id) != 64 {
		return errShareBusy
	}
	var record [80]byte
	if _, err := s.primary.ReadAt(record[:], 0); err != nil || !bytes.Equal(record[:64], []byte(id)) {
		return errShareBusy
	}
	stillActive := func() bool {
		if err := exclusiveShare(s.primary); err != errShareBusy {
			if err == nil {
				_ = unix.Flock(int(s.primary.Fd()), unix.LOCK_UN)
			}
			return false
		}
		var current [80]byte
		_, err := s.primary.ReadAt(current[:], 0)
		return err == nil && current == record
	}
	if !stillActive() {
		return errShareBusy
	}
	s.done = make(chan struct{})
	go func() {
		defer close(s.done)
		ticker := time.NewTicker(200 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-s.Done():
				return
			case <-ticker.C:
				if !stillActive() {
					s.cancel(nil)
					return
				}
			}
		}
	}()
	return nil
}
