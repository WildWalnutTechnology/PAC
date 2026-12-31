package sshd

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// One authenticated SSH channel, one outstanding request. Only the transport
// stays open. Each operation gets a fresh screen helper with the node's own
// identity, config, activity log and system permission checks.
const (
	screenSubsystem  = "pac-screen-v1"
	EnvScreenChannel = "PAC_NODE_SCREEN_CHANNEL"
	screenMaxInput   = 1 << 20
)

func screenChannelEnabled(env []string) bool {
	for _, item := range env {
		if file, ok := strings.CutPrefix(item, "PAC_NODE_SCREEN_FILE="); ok && filepath.IsAbs(file) {
			return screenBinary(env) != ""
		}
	}
	return false
}

// A request is q | length:u32be | canonical arguments | LF | optional stdin.
// Never pass a peer-supplied program, environment, shell command or file path.
// Only a full, observed view may accompany a batch of actions.
func readScreenRequest(r io.Reader, env []string) (*exec.Cmd, error) {
	var head [5]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(head[1:])
	if head[0] != 'q' || n > screenMaxInput+513 || n == 0 {
		return nil, errInvalidScreenRequest
	}
	data := make([]byte, n)
	if _, err := io.ReadFull(r, data); err != nil {
		return nil, errInvalidScreenRequest
	}
	line, body, ok := bytes.Cut(data, []byte{'\n'})
	if !ok || len(line) > 512 || len(body) > screenMaxInput || !agentScreenArgs.Match(line) {
		return nil, errInvalidScreenRequest
	}
	args := string(line)
	capture := strings.HasPrefix(args, "snapshot --out - ") && len(body) == 0
	// A receipt-only input has no output flag. A confirmation frame must use
	// the binary transport. Both forms require the observed view and timestamp.
	input := strings.HasPrefix(args, "input ") && strings.Contains(args, " --since ") && len(body) > 0 &&
		(!strings.Contains(args, " --snapshot ") || strings.HasSuffix(args, " --out -"))
	if !capture && !input {
		return nil, errInvalidScreenRequest
	}
	cmd := screenProgram(env, append([]string{"screen"}, strings.Split(args, " ")...))
	if cmd == nil {
		return nil, errInvalidScreenRequest
	}
	cmd.Stdin = bytes.NewReader(body)
	return cmd, nil
}

var errInvalidScreenRequest = errors.New("invalid screen request")

// Same response records as the local PAC App screen host. Serialize stdout
// and stderr to keep JPEG bytes independent from the receipt.
type screenOutput struct {
	w    io.Writer
	mu   *sync.Mutex
	kind byte
}

func (o screenOutput) Write(data []byte) (int, error) {
	var head [5]byte
	head[0] = o.kind
	binary.BigEndian.PutUint32(head[1:], uint32(len(data)))
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err := o.w.Write(head[:]); err != nil {
		return 0, err
	}
	return o.w.Write(data)
}

func (s *session) serveScreenRequests() {
	status := 1
	defer func() { s.finish(status) }()
	ue := s.c.srv.env.Get()
	// No client environment requests on this channel.
	env := append(slices.Clone(ue.Vars), s.c.env...)
	env = append(env, s.c.srv.Env...)
	env = append(env, EnvPeer+"="+s.c.peer, EnvSession+"="+s.id, "PAC_SCREEN_CONTROLLER_KEY=", EnvScreenChannel+"=1")
	if _, err := s.ch.Write([]byte{1}); err != nil {
		return
	}
	var mu sync.Mutex
	for {
		idle := time.AfterFunc(30*time.Second, func() { s.ch.Close() })
		cmd, err := readScreenRequest(s.ch, s.c.srv.Env)
		if !idle.Stop() {
			return
		}
		if err == io.EOF {
			status = 0
			return
		}
		if err != nil {
			return
		}
		select {
		case <-s.screenDone:
			return
		default:
		}
		cmd.Dir, cmd.Env = ue.Home, env
		cmd.Stdout = screenOutput{s.ch, &mu, 'o'}
		cmd.Stderr = screenOutput{s.ch, &mu, 'e'}
		detach(cmd)
		if err := cmd.Start(); err != nil {
			return
		}
		p := &process{cmd: cmd, exited: make(chan struct{})}
		go func() {
			select {
			case <-s.screenDone:
				hangup(p)
			case <-p.exited:
			}
		}()
		code := exitCode(cmd.Wait())
		close(p.exited)
		var exit [4]byte
		binary.BigEndian.PutUint32(exit[:], uint32(int32(code)))
		done := screenOutput{s.ch, &mu, 'x'}
		if _, err := done.Write(exit[:]); err != nil {
			return
		}
	}
}
