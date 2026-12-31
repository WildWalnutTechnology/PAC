package screenrtc

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	remote "github.com/wuzihuang/pac/pac-node/internal/remotescreen"
)

// GrantRequest returns private issuer data. Only transient issuer failures
// are retryable. Revocation, invalid replies and SDK failures end the session.
type GrantRequest func(ctx context.Context) (data []byte, retry bool)

type managedGrant struct {
	Pair      []Ticket `json:"pair"`
	ExpiresAt int64    `json:"expiresAt"`
	Renewable bool     `json:"renewable"`
}

var errGrant = errors.New("invalid screen RTC grant")

func decodeGrant(data []byte) (managedGrant, error) {
	var grant managedGrant
	if json.Unmarshal(data, &grant) != nil || len(grant.Pair) != 2 ||
		!validPair(grant.Pair[0], grant.Pair[1]) || grant.Pair[0].InputOnly {
		return managedGrant{}, errGrant
	}
	remaining := time.Until(time.UnixMilli(grant.ExpiresAt))
	if remaining <= time.Minute || remaining > 2*time.Hour+time.Minute {
		return managedGrant{}, errGrant
	}
	return grant, nil
}

func (g managedGrant) refresh(ctx context.Context, request GrantRequest) (managedGrant, error) {
	for attempt := 0; attempt < 3; attempt++ {
		if ctx.Err() != nil {
			return managedGrant{}, ctx.Err()
		}
		attemptCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
		data, retry := request(attemptCtx)
		timedOut := attemptCtx.Err() != nil
		cancel()
		if !retry && !timedOut {
			next, err := decodeGrant(data)
			clear(data)
			if err != nil || !next.Renewable || next.ExpiresAt <= g.ExpiresAt ||
				time.Until(time.UnixMilli(next.ExpiresAt)) <= 6*time.Minute {
				return managedGrant{}, errGrant
			}
			for i, old := range g.Pair {
				fresh := next.Pair[i]
				if fresh.Token == g.Pair[0].Token || fresh.Token == g.Pair[1].Token {
					return managedGrant{}, errGrant
				}
				old.Token = fresh.Token
				if old != fresh {
					return managedGrant{}, errGrant
				}
			}
			return next, nil
		}
		clear(data)
		if attempt == 2 {
			break
		}
		select {
		case <-ctx.Done():
			return managedGrant{}, ctx.Err()
		case <-time.After(time.Second << attempt):
		}
	}
	return managedGrant{}, errGrant
}

func ManagedPublisher(ctx context.Context, helper string, data []byte, request GrantRequest) (*remote.H264Transport, func() error, error) {
	grant, err := decodeGrant(data)
	if err != nil || (grant.Renewable && request == nil) {
		return nil, nil, errGrant
	}
	session, cancel := context.WithCancel(ctx)
	// Keep the legacy early shutdown and a hard deadline even when a
	// renewable viewer never acknowledges the initial subscription.
	guard := time.AfterFunc(time.Until(time.UnixMilli(grant.ExpiresAt))-time.Minute, cancel)
	transport, ep, err := publish(session, helper, [2]Ticket(grant.Pair))
	if err != nil {
		guard.Stop()
		cancel()
		return nil, nil, err
	}
	if grant.Renewable {
		lead := 2 * time.Minute
		transport.Renew = func(active context.Context) (json.RawMessage, error) {
			select {
			case <-active.Done():
				return nil, active.Err()
			case <-session.Done():
				return nil, session.Err()
			case <-time.After(time.Until(time.UnixMilli(grant.ExpiresAt)) - lead):
			}
			renewCtx, stop := context.WithCancel(active)
			unlink := context.AfterFunc(session, stop)
			defer stop()
			defer unlink()
			next, err := grant.refresh(renewCtx, request)
			if err != nil {
				return nil, err
			}
			updateCtx, done := context.WithTimeout(renewCtx, 8*time.Second)
			defer done()
			if err := ep.updateToken(updateCtx, transport, next.Pair[0].Token); err != nil {
				return nil, err
			}
			if renewCtx.Err() != nil || !guard.Reset(time.Until(time.UnixMilli(next.ExpiresAt))-time.Minute) {
				guard.Stop()
				return nil, errGrant
			}
			grant, lead = next, 5*time.Minute
			return json.Marshal(next.Pair[1])
		}
	}
	return transport, func() error {
		guard.Stop()
		defer cancel()
		return ep.Close()
	}, nil
}

func publish(ctx context.Context, helper string, pair [2]Ticket) (*remote.H264Transport, *Endpoint, error) {
	ep, err := Open(ctx, helper, pair[0], Options{})
	if err != nil {
		return nil, nil, err
	}
	transport := ep.Transport()
	transport.MaxBitrateKbps = pair[0].Kbps
	if pair[0].InputOnly {
		transport.InputOnly = true
		transport.Out, transport.Feedback = nil, nil
	}
	// In the 1440p60 test room the initial 0.8 Mbps estimate took ~1.3s
	// to converge. Applying it to VideoToolbox immediately skipped pictures
	// and left the receiver with a deeper jitter buffer.
	transport.RateProbe = 1500 * time.Millisecond
	transport.Subscriber, err = json.Marshal(pair[1])
	if err != nil {
		ep.Close()
		return nil, nil, err
	}
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	// An optional input path must never hold the first PAC picture waiting
	// for an SDK join. Before it becomes available only PAC carries input.
	started, joined := pair[0].InputOnly, pair[0].InputOnly
	for !started || !joined {
		select {
		case <-ctx.Done():
			ep.Close()
			return nil, nil, ctx.Err()
		case <-timer.C:
			ep.Close()
			return nil, nil, errors.New("RTC publisher startup timeout")
		case ev, ok := <-ep.Events():
			if !ok || ev.Type == "error" || ev.Type == "stop" {
				ep.Close()
				return nil, nil, errors.New("RTC publisher unavailable")
			}
			joined = joined || ev.Type == "joined"
			started = started || ev.Type == "start"
		}
	}
	go func() {
		for ev := range ep.Events() {
			if ev.Type == "error" || ev.Type == "stop" {
				ep.Close()
				return
			}
		}
	}()
	return transport, ep, nil
}
