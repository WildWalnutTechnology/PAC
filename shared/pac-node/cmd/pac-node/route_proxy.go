package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/relay"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

type routeCandidate struct {
	Kind        string `json:"kind"`
	Config      string `json:"config"`
	Destination string `json:"destination"`
	Socks       string `json:"socks"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	BrokerPort  int    `json:"brokerPort"`
	Capability  string `json:"capability"`
}
type routePlan struct {
	Mode   string           `json:"mode"`
	Routes []routeCandidate `json:"routes"`
}
type probeStream struct {
	io.Reader
	io.Writer
	close       func()
	regional    *relay.RegionalCooldown
	setup       time.Duration
	pairedRelay bool
	deadlines   <-chan int64
}

func requestBroker(ctx context.Context, item routeCandidate, endpoint string, resume bool) ([]byte, error) {
	if item.BrokerPort < 1 || item.BrokerPort > 65535 || len(item.Capability) != 64 {
		return nil, errors.New("invalid route broker")
	}
	req, err := http.NewRequestWithContext(ctx, "POST", "http://127.0.0.1:"+strconv.Itoa(item.BrokerPort)+endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+item.Capability)
	if resume {
		req.Header.Set("X-Pac-SSH-Stream", "resume")
	}
	client := http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusConflict:
		return nil, relay.ErrUpgradeRefused
	case http.StatusTooManyRequests:
		return nil, relay.ErrRateLimited
	}
	if resp.StatusCode != 200 {
		return nil, errors.New("route broker unavailable")
	}
	return io.ReadAll(io.LimitReader(resp.Body, 8192))
}

// Only a PAC-managed ssh jump, the bundled SOCKS proxy or an authenticated
// loopback ticket broker can be used. No command line comes from the network.
func openRoute(ctx context.Context, dir string, item routeCandidate, recent *relay.RegionalCooldown) (*probeStream, error) {
	if item.Kind == "relay" {
		c, next, err := relay.DialBroker(ctx, func(ctx context.Context, resume bool) ([]byte, error) {
			return requestBroker(ctx, item, "/ticket", resume)
		}, recent)
		if err != nil {
			return nil, err
		}
		return &probeStream{Reader: c, Writer: c, close: func() { c.Close() }, regional: next, pairedRelay: true, deadlines: relay.BrokerDeadlines(c)}, nil
	}
	var cmd *exec.Cmd
	switch item.Kind {
	case "gateway":
		host, port, err := net.SplitHostPort(item.Destination)
		n, numberErr := strconv.Atoi(port)
		if (item.Config != "hop_config" && item.Config != "backup_hop_config") || err != nil || host == "" || numberErr != nil || n < 1 || n > 65535 {
			return nil, errors.New("invalid jump route")
		}
		cmd = backgroundCommand(ctx, "ssh", "-F", filepath.Join(dir, item.Config), "-W", item.Destination, "pac-hop")
	case "tailnet":
		h, port, err := net.SplitHostPort(item.Socks)
		number, portErr := strconv.ParseUint(port, 10, 16)
		if err != nil || portErr != nil || number == 0 || h != "127.0.0.1" || item.Port != 22 || item.Host == "" || strings.HasPrefix(item.Host, "-") {
			return nil, errors.New("invalid private route")
		}
		// raceRoutes owns retries and fallback. The standalone proxy would
		// retry this same SOCKS endpoint for 20s after an explicit refusal.
		c, err := tunnel.DialSOCKS(ctx, item.Socks, net.JoinHostPort(item.Host, "22"))
		if err != nil {
			return nil, err
		}
		return &probeStream{Reader: c, Writer: c, close: func() { c.Close() }}, nil
	default:
		return nil, errors.New("invalid route type")
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		stdin.Close()
		return nil, err
	}
	cmd.Stderr = os.Stderr
	if err = cmd.Start(); err != nil {
		stdin.Close()
		stdout.Close()
		return nil, err
	}
	return &probeStream{Reader: stdout, Writer: stdin, close: func() { stdin.Close(); stdout.Close(); _ = cmd.Process.Kill(); _ = cmd.Wait() }}, nil
}

func readBanner(s *probeStream) error {
	reader, err := relay.ReadSSHBanner(s.Reader)
	if err == nil {
		s.Reader = reader
	}
	return err
}

type routeResult struct {
	slot   int
	index  int
	stream *probeStream
	err    error
}

type routeStatus struct {
	Mode      string                  `json:"mode"`
	Types     []string                `json:"types"`
	Kind      string                  `json:"kind"`
	Index     int                     `json:"index"`
	At        int64                   `json:"at"`
	SetupMs   int64                   `json:"setupMs,omitempty"`
	Cooldowns [3]int64                `json:"cooldowns"`
	Regional  *relay.RegionalCooldown `json:"regionalCooldown,omitempty"`
}

const (
	routeRetry     = 30 * time.Second
	nodeStartRetry = 3 * time.Second
)

// Measure from the candidate's own start to the SSH identification, excluding
// time spent waiting behind another path. A delayed probe never kills the leader.
func (s routeStatus) headStart() time.Duration {
	if s.SetupMs <= 0 {
		return 750 * time.Millisecond
	}
	return 2 * time.Duration(max(175, min(750, s.SetupMs))) * time.Millisecond
}

func (s *routeStatus) selected(plan routePlan, first, winner int, stream *probeStream, now time.Time) {
	if s.Mode == "direct" && first != winner && s.Types[first] == "tailnet" && s.Cooldowns[first] == 0 {
		// The private network can be silent rather than return an error.
		// Subsequent relay-only successes must not extend this deadline.
		retry := routeRetry
		if s.Index < 0 && plan.Routes[first].Socks == "" {
			// The first connection can outrun local startup. Reconsider once
			// on the next natural dial without disturbing the live relay.
			retry = nodeStartRetry
		}
		s.Cooldowns[first] = now.Add(retry).UnixMilli()
	}
	s.Kind, s.Index, s.At = s.Types[winner], winner, now.UnixMilli()
	s.SetupMs = max(1, stream.setup.Milliseconds())
	s.Cooldowns[winner] = 0
	s.Regional = stream.regional
}

// The status can reorder existing candidates only. It cannot add a route,
// transfer credentials or authorize a probe after an account policy change.
func routeOrder(dir string, plan routePlan, now time.Time) (routeStatus, []int) {
	types := make([]string, len(plan.Routes))
	order := make([]int, len(plan.Routes))
	for i, item := range plan.Routes {
		types[i] = item.Kind
		order[i] = i
	}
	status := routeStatus{Mode: plan.Mode, Types: types, Index: -1}
	f, err := os.Open(filepath.Join(dir, "route_status.json"))
	if err != nil {
		return status, order
	}
	defer f.Close()
	var prev routeStatus
	if json.NewDecoder(io.LimitReader(f, 2048)).Decode(&prev) != nil || prev.Mode != plan.Mode || !slices.Equal(prev.Types, types) {
		return status, order
	}
	for i, until := range prev.Cooldowns {
		if until > now.UnixMilli() && until <= now.Add(routeRetry).UnixMilli() {
			status.Cooldowns[i] = until
		}
	}
	if prev.Index >= 0 && prev.Index < len(types) && types[prev.Index] == prev.Kind && prev.At <= now.UnixMilli() && prev.At > now.Add(-2*time.Minute).UnixMilli() {
		status.Kind, status.Index, status.At = prev.Kind, prev.Index, prev.At
		status.SetupMs = prev.SetupMs
		if prev.Kind == "relay" && prev.Regional.Active(now) {
			status.Regional = prev.Regional
		}
	}
	rank := func(i int) int {
		if status.Cooldowns[i] > 0 {
			return 2
		}
		// On a natural reconnect retry the private network after its own
		// cooldown, even when frequent SSH helpers keep the relay hint fresh.
		if status.Index == i && !(plan.Mode == "direct" && status.Kind == "relay") {
			return 0
		}
		return 1
	}
	slices.SortStableFunc(order, func(a, b int) int { return rank(a) - rank(b) })
	return status, order
}

// Several SSH helpers can run together. A unique temporary file keeps writes
// atomic without recreating a directory removed on sign-out.
func writeRouteStatus(dir string, status routeStatus) {
	f, err := os.CreateTemp(dir, ".route-status-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	writeErr := json.NewEncoder(f).Encode(status)
	if err := f.Close(); writeErr != nil || err != nil {
		return
	}
	_ = os.Rename(f.Name(), filepath.Join(dir, "route_status.json"))
}

type routeDial func(context.Context, int) (*probeStream, error)

type relayPairing struct {
	index    int
	progress <-chan struct{}
}

// A timeout is a normal failed result, even if it fires while reading a silent
// banner. The coordinator must be notified to give another route its slot.
func probeRoute(ctx context.Context, cancel context.CancelFunc, i int, limit time.Duration, dial routeDial, paired chan<- relayPairing) routeResult {
	started := time.Now()
	timer := time.AfterFunc(limit, cancel)
	s, err := dial(ctx, i)
	if err == nil {
		s.close = sync.OnceFunc(s.close)
		stop := context.AfterFunc(ctx, s.close)
		if paired != nil && s.pairedRelay {
			// Even a partial identification counts as progress. The banner
			// reader reuses this buffer and all bytes reach the final SSH client.
			reader := bufio.NewReader(s.Reader)
			s.Reader = reader
			progress := make(chan struct{})
			paired <- relayPairing{i, progress}
			_, err = reader.Peek(1)
			close(progress)
		}
		if err == nil {
			err = readBanner(s)
		}
		s.setup = time.Since(started)
		stop()
	}
	if !timer.Stop() || ctx.Err() != nil {
		err = context.DeadlineExceeded
	}
	if err != nil {
		cancel()
		if s != nil {
			s.close()
			s = nil
		}
	}
	return routeResult{index: i, stream: s, err: err}
}

func raceRoutes(ctx context.Context, order []int, delay, firstLimit time.Duration, dial routeDial, failed func(int)) (*probeStream, int, error) {
	result := make(chan routeResult)
	finished := make(chan struct{})
	defer close(finished)
	// A relay can be the only remaining route after private routes fail.
	// Its one replacement needs a separate cancellation slot, not a new policy index.
	cancels := make([]context.CancelFunc, len(order)+1)
	paired := make(chan relayPairing, len(order))
	started, active := 0, 0
	start := func(i int) {
		slot := started
		var notify chan<- relayPairing
		if slot < len(order) {
			notify = paired
		}
		// Give a third candidate time to complete before OpenSSH's outer timeout.
		limit := 20 * time.Second
		if started == 0 && len(order) > 2 {
			limit = firstLimit
		}
		started++
		active++
		attempt, cancel := context.WithCancel(ctx)
		cancels[slot] = cancel
		go func() {
			r := probeRoute(attempt, cancel, i, limit, dial, notify)
			r.slot = slot
			select {
			case result <- r:
			case <-finished:
				if r.stream != nil {
					r.stream.close()
				}
			}
		}()
	}
	winner := -1
	defer func() {
		for i, cancel := range cancels {
			if cancel != nil && i != winner {
				cancel()
			}
		}
	}()
	start(order[0])
	timer := time.NewTimer(delay)
	defer timer.Stop()
	pairedSlot, retiring := -1, -1
	var standby, rotate <-chan time.Time
	var progress <-chan struct{}
	timeout := time.NewTimer(27 * time.Second)
	defer timeout.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil, -1, ctx.Err()
		case <-timeout.C:
			return nil, -1, errors.New("SSH routes timed out")
		case p := <-paired:
			// Only after an authorized pairing, never on a slow ticket,
			// refusal or rate limit. The broker supplies a fresh one-use
			// credential and the policy is rechecked before each dial.
			pairedSlot = slices.Index(order, p.index)
			progress = p.progress
			standby = time.After(max(2*time.Second, 2*delay))
			rotate = time.After(firstLimit)
		case <-standby:
			standby = nil
		case <-rotate:
			// Two occupied slots can otherwise block recovery for 20s.
			// Retire only a paired relay with zero SSH bytes. Never sacrifice
			// the independent route or open a third simultaneous connection.
			if started == len(order) && active == 2 && cancels[pairedSlot] != nil {
				select {
				case <-progress:
				default:
					retiring = pairedSlot
					cancels[retiring]()
				}
			}
		case <-timer.C:
			if started < len(order) && active < 2 {
				start(order[started])
			}
		case r := <-result:
			active--
			if ctx.Err() != nil {
				if r.stream != nil {
					r.stream.close()
				}
				return nil, -1, ctx.Err()
			}
			if r.slot == retiring {
				if r.stream != nil {
					r.stream.close()
				}
				cancels[r.slot] = nil
				start(r.index)
				continue
			}
			if r.err == nil {
				winner = r.slot
				closeStream := r.stream.close
				r.stream.close = func() { cancels[winner](); closeStream() }
				return r.stream, r.index, nil
			}
			cancels[r.slot] = nil // probeRoute has already cancelled the failed attempt
			failed(r.index)
			if started < len(order) {
				start(order[started])
			} else if active == 0 {
				return nil, -1, fmt.Errorf("all SSH routes failed: %w", r.err)
			}
		}
		// Keep at most two probes alive. Never replace an alternate route
		// just because another pairing is slow to produce an SSH banner.
		if pairedSlot >= 0 && retiring < 0 && standby == nil && started == len(order) && active == 1 && cancels[pairedSlot] != nil && ctx.Err() == nil {
			start(order[pairedSlot])
		}
	}
}

func loadRoutePlan(path string) (routePlan, []byte, error) {
	var plan routePlan
	f, err := os.Open(path)
	if err != nil {
		return plan, nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return plan, nil, errors.New("unsafe route file")
	}
	data, err := io.ReadAll(io.LimitReader(f, 16385))
	if err != nil || len(data) > 16384 || json.Unmarshal(data, &plan) != nil || (plan.Mode != "direct" && plan.Mode != "gateway") || len(plan.Routes) < 1 || len(plan.Routes) > 3 {
		return plan, nil, errors.New("invalid route plan")
	}
	for _, item := range plan.Routes {
		if item.Kind != "relay" && !(plan.Mode == "gateway" && item.Kind == "gateway") && !(plan.Mode == "direct" && item.Kind == "tailnet") {
			return plan, nil, errors.New("route forbidden by policy")
		}
	}
	return plan, data, nil
}

func cmdRouteProxy(ctx context.Context, args []string) error {
	if len(args) != 2 || args[0] != "--config" {
		return errors.New("route-proxy --config FILE")
	}
	plan, original, err := loadRoutePlan(args[1])
	if err != nil {
		return err
	}
	dir := filepath.Dir(args[1])
	status, order := routeOrder(dir, plan, time.Now())
	previous, recent := status.Index, status.Regional
	fresh := func() bool { _, data, err := loadRoutePlan(args[1]); return err == nil && bytes.Equal(original, data) }
	s, i, err := raceRoutes(ctx, order, status.headStart(), 6*time.Second, func(c context.Context, i int) (*probeStream, error) {
		if !fresh() {
			return nil, errors.New("route policy changed")
		}
		item := plan.Routes[i]
		if item.Kind == "tailnet" && item.Socks == "" {
			// A pending local node competes within the normal SSH route budget.
			// Read only its loopback address and recheck policy after the wait.
			broker := slices.IndexFunc(plan.Routes, func(r routeCandidate) bool { return r.Kind == "relay" })
			if broker < 0 {
				return nil, errors.New("missing private route broker")
			}
			data, err := requestBroker(c, plan.Routes[broker], "/socks", false)
			var local struct {
				Socks string `json:"socks"`
			}
			if err != nil || json.Unmarshal(data, &local) != nil || !fresh() || c.Err() != nil {
				return nil, errors.New("private route unavailable")
			}
			item.Socks = local.Socks
		}
		if i == previous {
			return openRoute(c, dir, item, recent)
		}
		return openRoute(c, dir, item, nil)
	}, func(i int) {
		status.Cooldowns[i] = time.Now().Add(routeRetry).UnixMilli()
		if i == previous {
			status.Regional = nil
		}
	})
	if s != nil {
		defer s.close()
	}
	if !fresh() {
		return errors.New("route policy changed")
	}
	if err == nil {
		status.selected(plan, order[0], i, s, time.Now())
	}
	writeRouteStatus(dir, status)
	if err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "PAC route connected: %s candidate %d\n", plan.Routes[i].Kind, i+1)
	done := make(chan error, 2)
	go func() { _, err := io.Copy(s.Writer, os.Stdin); done <- err }()
	go func() { _, err := io.Copy(os.Stdout, s.Reader); done <- err }()
	for {
		select {
		case err := <-done:
			return err
		case <-ctx.Done():
			return ctx.Err()
		case deadline := <-s.deadlines:
			// Only a scheduling hint on this invocation's local stderr.
			// Never send an identifier or a ticket to the renderer.
			fmt.Fprintf(os.Stderr, "PAC relay recovery: %d\n", deadline)
		}
	}
}
