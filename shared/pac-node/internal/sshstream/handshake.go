package sshstream

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"time"
)

const (
	Open      = "open"
	Resume    = "resume"
	sshHello  = "\x02PAC1"
	sshReady  = "\x03PAC1"
	claimSize = len(ID{}) + 2*8 // stream ID, epoch and cumulative ACK
)

type Offer struct {
	net.Conn
	ID ID
}

type prefixedSSH struct {
	net.Conn
	reader io.Reader
}

func (p *prefixedSSH) Read(b []byte) (int, error) { return p.reader.Read(b) }

// Install the timeout before the cancellation hook so we cannot overwrite
// an already-cancelled context's immediate deadline. A successful handshake
// detaches the socket from the dial context before returning it to the stream.
func sshHandshake(ctx context.Context, c net.Conn, timeout time.Duration, exchange func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := c.SetDeadline(time.Now().Add(timeout)); err != nil {
		return err
	}
	stop := context.AfterFunc(ctx, func() { _ = c.SetDeadline(time.Now()) })
	err := exchange()
	if !stop() || ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return err
	}
	return c.SetDeadline(time.Time{})
}

// Old listeners return a one-byte data-channel ACK or a raw SSH identification
// over WSS. Never write a stream identifier until the new peer has opted in.
func ReadOffer(ctx context.Context, c net.Conn, mode string, direct bool) (net.Conn, error) {
	if mode == "" && !direct {
		return c, nil
	}
	conn := c
	err := sshHandshake(ctx, c, 3*time.Second, func() error {
		var hello [len(sshHello)]byte
		if _, err := io.ReadFull(c, hello[:1]); err != nil {
			return err
		}
		switch {
		case direct && hello[0] == 1 && (mode == "" || mode == Open):
			return nil
		case !direct && mode == Open && hello[0] != sshHello[0] && hello[0] != sshReady[0]:
			conn = &prefixedSSH{c, io.MultiReader(bytes.NewReader(hello[:1]), c)}
			return nil
		case mode == Open && hello[0] == sshHello[0]:
		case mode == Resume && hello[0] == sshReady[0]:
		default:
			return errSSHFrame
		}
		if _, err := io.ReadFull(c, hello[1:]); err != nil {
			return err
		}
		if string(hello[:]) == sshReady {
			return nil
		}
		if string(hello[:]) != sshHello {
			return errSSHFrame
		}
		offer := &Offer{Conn: c}
		conn = offer
		_, err := io.ReadFull(c, offer.ID[:])
		return err
	})
	if err != nil {
		go c.Close() // a graceful WSS close can outlive the whole dial budget
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("sshstream: SSH path handshake failed")
	}
	return conn, nil
}

// ReadRelayResume runs after pairing. Both standing offers can be stale after
// a network change, even if the Worker answers instantly. Bound the wait for
// just the peer's five-byte readiness marker. Allow the full timeout again
// after two failures, and never shorten ticket, TLS or epoch negotiation.
func (a Attempt) ReadRelayResume(ctx context.Context, c net.Conn) (net.Conn, error) {
	if !a.Prepare && !a.Promote && a.Failures < 2 {
		var cancel context.CancelFunc
		wait := max(1200*time.Millisecond, 4*a.Latency)
		if a.Failures == 0 && a.Latency > 0 {
			wait = max(450*time.Millisecond, 2*a.Latency)
		}
		ctx, cancel = context.WithTimeout(ctx, wait)
		defer cancel()
	}
	return ReadOffer(ctx, c, Resume, false)
}

func writeSSHBytes(c net.Conn, data []byte) error {
	n, err := c.Write(data)
	if err == nil && n != len(data) {
		return io.ErrShortWrite
	}
	return err
}

// The stream ID is random, never part of a URL, ticket or log. A late commit
// from a timed-out path cannot replace a newer one. ACKs trim both send windows.
func (p sshPermit) send(c net.Conn, id ID) (uint64, error) {
	size := claimSize
	if len(p.early) > 0 {
		size = relayBatch * frameSize
	}
	msg := append(make([]byte, 0, size), id[:]...)
	msg = binary.BigEndian.AppendUint64(msg, p.epoch)
	msg = binary.BigEndian.AppendUint64(msg, p.ack)
	var replayed uint64
	for _, f := range p.early {
		msg = appendFrame(msg, f, p.ack)
		replayed = f.seq
	}
	return replayed, writeSSHBytes(c, msg)
}

func readCommit(c net.Conn, reserved bool, backlog chan<- uint64) (uint64, error) {
	for {
		f, err := readSSHFrame(c)
		if err != nil {
			return 0, err
		}
		// An advisory cursor from the reservation can arrive just before
		// a deliberate promotion. Never count it as a commit or refusal.
		if reserved && f.seq == reserveTag && len(f.data) == 0 {
			select {
			case backlog <- f.ack:
			default:
			}
			continue
		}
		if f.seq != 0 {
			return 0, ErrRefused
		}
		return f.ack, nil
	}
}

func resumeSSH(ctx context.Context, c net.Conn, id ID, p sshPermit, reserved bool) (uint64, uint64, error) {
	var peerACK, replayed uint64
	err := sshHandshake(ctx, c, 2*time.Second, func() error {
		var err error
		replayed, err = p.send(c, id)
		if err == nil {
			peerACK, err = readCommit(c, reserved, nil)
		}
		return err
	})
	return peerACK, replayed, err
}

// SendOffer starts negotiation after the listener has authorized the peer.
func SendOffer(c net.Conn) (ID, error) {
	var id ID
	rand.Read(id[:])
	err := writeSSHBytes(c, append([]byte(sshHello), id[:]...))
	return id, err
}

// Claim is untrusted until the listener checks the original peer, policy
// generation and session identity in its own registry.
type Claim struct {
	ID         ID
	epoch, ack uint64
}

func ReadClaim(c net.Conn) (Claim, error) {
	if err := writeSSHBytes(c, []byte(sshReady)); err != nil {
		return Claim{}, err
	}
	return readClaim(c)
}

func readClaim(c net.Conn) (Claim, error) {
	var msg [claimSize]byte
	if _, err := io.ReadFull(c, msg[:]); err != nil {
		return Claim{}, err
	}
	return Claim{ID(msg[:len(ID{})]), binary.BigEndian.Uint64(msg[len(ID{}):]), binary.BigEndian.Uint64(msg[len(ID{})+8:])}, nil
}

// Attach consumes the route on success. Only the actor commits the epoch.
func (s *Stream) Attach(route Route, claim Claim) bool {
	if claim.ID != s.id || s.dial != nil || s.ctx.Err() != nil {
		return false
	}
	if claim.epoch == 0 {
		if !s.standby || claim.ack != reserveTag {
			return false
		}
		var err error
		claim, err = s.waitForClaim(route)
		if err != nil || claim.ID != s.id || claim.epoch == 0 || s.ctx.Err() != nil {
			return false
		}
	}
	select {
	case s.move <- sshMove{route: route, epoch: claim.epoch, ack: claim.ack}:
		return true
	case <-s.ctx.Done():
	case <-s.done:
	case <-time.After(2 * time.Second):
	}
	return false
}

func Refuse(c net.Conn) {
	_ = writeSSHFrames(c, []sshFrame{{seq: sshFinish}}, make([]byte, sshHeader))
}
