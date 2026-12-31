package sshd

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/wuzihuang/pac/pac-node/internal/version"
)

// 命令退出后，还拿着输出管道的后台进程最多再等这么久。
const outputGrace = time.Second

// Older Windows nodes reject this subsystem, so a rejected PTY request can
// never silently fall back to a non-interactive shell.
const terminalSubsystem = "pac-terminal-v1"

type ptyRequest struct {
	Term       string
	Cols, Rows uint32
	W, H       uint32
	Modes      string
}

// session 是连接里的一个会话通道：一次命令、一个终端，或 sftp。
type session struct {
	c  *conn
	id string
	ch ssh.Channel

	env        []string
	pty        *ptyRequest
	proc       *process
	busy       bool
	screenDone chan struct{}

	finishOnce sync.Once
}

type process struct {
	cmd    *exec.Cmd
	tty    *ptyFile
	exited chan struct{}
}

func (s *session) serve(reqs <-chan *ssh.Request) {
	for req := range reqs {
		ok := false
		switch req.Type {
		case "env":
			var p struct{ Name, Value string }
			if ssh.Unmarshal(req.Payload, &p) == nil && p.Name != "" && !strings.ContainsAny(p.Name, "=\x00") && !reservedScreenVariable(p.Name, runtime.GOOS == "windows") && !s.busy {
				s.env = append(s.env, p.Name+"="+p.Value)
				ok = true
			}
		case "pty-req":
			var p ptyRequest
			if ptySupported && !s.busy && ssh.Unmarshal(req.Payload, &p) == nil {
				s.pty = &p
				ok = true
			}
		case "window-change":
			var p struct{ Cols, Rows, W, H uint32 }
			if ssh.Unmarshal(req.Payload, &p) == nil && s.pty != nil {
				s.pty.Cols, s.pty.Rows = p.Cols, p.Rows
				if s.proc != nil && s.proc.tty != nil {
					s.proc.tty.Resize(p.Cols, p.Rows)
				}
				ok = true
			}
		case "signal":
			var p struct{ Signal string }
			if ssh.Unmarshal(req.Payload, &p) == nil && s.proc != nil {
				ok = signalGroup(s.proc, p.Signal)
			}
		case "shell", "exec", "subsystem":
			var p struct{ Value string }
			if req.Type != "shell" && ssh.Unmarshal(req.Payload, &p) != nil {
				break
			}
			screen := req.Type == "subsystem" && p.Value == screenSubsystem && s.pty == nil && screenChannelEnabled(s.c.srv.Env)
			terminal := req.Type == "subsystem" && p.Value == terminalSubsystem && s.pty != nil
			wake := req.Type == "subsystem" && s.pty == nil && wakeSubsystem.MatchString(p.Value)
			if s.busy || (req.Type == "subsystem" && p.Value != "sftp" && !screen && !terminal && !wake) {
				break
			}
			s.busy, ok = true, true
			req.Reply(true, nil)
			switch req.Type {
			case "subsystem":
				if wake {
					s.begin("subsystem", p.Value)
					go s.serveWake(p.Value)
				} else if terminal {
					s.run("shell", "")
				} else if screen {
					s.screenDone = make(chan struct{})
					s.begin("subsystem", screenSubsystem)
					go s.serveScreenRequests()
				} else {
					s.sftp()
				}
			default:
				s.run(req.Type, p.Value)
			}
			continue
		}
		// 其余的（代理转发 auth-agent-req、x11-req 等）一律回绝。
		if req.WantReply {
			req.Reply(ok, nil)
		}
	}
	// 对端关了通道：命令还在跑就连同它的进程组一起结束。
	if s.proc != nil {
		hangup(s.proc)
	}
	if s.screenDone != nil {
		close(s.screenDone)
	}
	s.ch.Close()
}

func (s *session) begin(kind, command string) {
	srv := s.c.srv
	command = truncate(command, maxCommandRunes)
	srv.begin(&Session{Session: s.id, Peer: s.c.peer, Tag: s.c.tag, Via: logVia(s.c.via), Kind: kind, Command: command})
	srv.Log.Write(Event{Event: kind, Session: s.id, Peer: s.c.peer, Tag: s.c.tag, Remote: s.c.remote, Via: logVia(s.c.via), Command: command})
}

func (s *session) finish(code int) {
	s.finishOnce.Do(func() {
		s.ch.CloseWrite()
		s.ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{uint32(code)}))
		s.ch.Close()
		srv := s.c.srv
		srv.end(s.id)
		srv.Log.Write(Event{Event: "end", Session: s.id, Peer: s.c.peer, Tag: s.c.tag, Remote: s.c.remote, Via: logVia(s.c.via), Exit: &code})
		srv.ended()
	})
}

func (s *session) sftp() {
	s.begin("sftp", "")
	home := s.c.srv.env.Get().Home
	files := newFileTransfers(home, func(path, direction string, bytes int64, interrupted bool) {
		e := Event{Event: "file", Session: s.id, Peer: s.c.peer, Tag: s.c.tag, Remote: s.c.remote, Via: logVia(s.c.via), Direction: direction, Path: path, Bytes: &bytes}
		if interrupted {
			e.Reason = "interrupted"
		}
		s.c.srv.Log.Write(e)
	})
	srv, err := sftp.NewServer(newObservedSFTP(keepOpen{s.ch}, files), sftp.WithServerWorkingDirectory(home))
	if err != nil {
		s.finish(1)
		return
	}
	go func() {
		err := srv.Serve()
		srv.Close()
		// 没关就断开的文件也记一行（已传的字节数）。
		files.finish()
		if err != nil && err != io.EOF {
			s.finish(1)
			return
		}
		s.finish(0)
	}()
}

// keepOpen 不让 sftp 服务端自己关通道：退出状态要在关之前发。
type keepOpen struct{ ssh.Channel }

func (keepOpen) Close() error { return nil }

// run 以本机用户的登录 shell 跑命令（exec：<shell> -c <命令>）或开一个登录 shell（shell）。
func (s *session) run(kind, command string) {
	s.begin(kind, command)
	ue := s.c.srv.env.Get()
	var cmd *exec.Cmd
	if kind == "exec" && s.pty == nil {
		cmd = agentScreenCommand(command, s.c.srv.Env)
	}
	screen := cmd != nil && screenChannelEnabled(s.c.srv.Env)
	var controller, windowsShare string
	if runtime.GOOS == "windows" && kind == "exec" && s.pty == nil && cmd == nil {
		if direct, key, matched := windowsShareCommand(command, s.c.srv.Env); matched {
			if direct == nil {
				s.finish(2)
				return
			}
			cmd, controller, windowsShare = direct, key, "1"
		}
	}
	// Start only the exact workspace bootstrap without a shell. Shell startup
	// output can corrupt NDJSON, and cmd.exe can re-quote App paths with spaces.
	if kind == "exec" && s.pty == nil && (command == `exec "${PAC_NODE_BIN-pac-node}" ws-rpc` ||
		command == `"%PAC_NODE_BIN%" ws-rpc`) {
		if path := screenBinary(s.c.srv.Env); path != "" {
			cmd = exec.Command(path, "ws-rpc")
		}
	}
	if cmd == nil {
		cmd = shellCommand(ue, command, kind == "shell")
	}
	cmd.Dir = ue.Home
	env := append(slices.Clone(ue.Vars), s.c.env...)
	env = append(env, s.env...)
	// 放在最后：对端用 env 请求改不掉这几项。
	env = append(env, s.c.srv.Env...)
	env = append(env, EnvPeer+"="+s.c.peer, EnvSession+"="+s.id, "PAC_SCREEN_CONTROLLER_KEY="+controller)
	if runtime.GOOS == "windows" {
		env = append(env, EnvWindowsShare+"="+windowsShare)
	}
	if screen {
		env = append(env, EnvScreenChannel+"=1")
	}
	p := &process{cmd: cmd, exited: make(chan struct{})}
	var outputs sync.WaitGroup
	var err error
	if s.pty != nil {
		cmd.Env = append(env, "TERM="+s.pty.Term)
		if p.tty, err = startPTY(cmd, s.pty.Cols, s.pty.Rows); err == nil {
			go io.Copy(p.tty, s.ch)
			outputs.Go(func() { drain(s.ch, p.tty, p.exited) })
		}
	} else {
		cmd.Env = env
		err = s.startPiped(p, &outputs)
	}
	if err != nil {
		fmt.Fprintf(s.ch.Stderr(), "%s: %v\r\n", version.CommandName, err)
		s.finish(127)
		return
	}
	s.proc = p
	var endAVC func()
	if windowsShare != "" && slices.Contains(cmd.Args, "h264") {
		if transport, ok := s.c.nc.(interface{ BeginScreenAVC() func() }); ok {
			endAVC = transport.BeginScreenAVC()
		}
	}
	go func() {
		if endAVC != nil {
			defer endAVC()
		}
		var code int
		if p.tty == nil {
			code = exitCode(cmd.Wait())
		} else {
			code = p.tty.wait(cmd)
		}
		close(p.exited)
		outputs.Wait()
		if p.tty != nil {
			p.tty.Close()
		}
		s.finish(code)
	}()
}

func (s *session) startPiped(p *process, outputs *sync.WaitGroup) error {
	cmd := p.cmd
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		return err
	}
	errR, errW, err := os.Pipe()
	if err != nil {
		outR.Close()
		outW.Close()
		return err
	}
	cmd.Stdout, cmd.Stderr = outW, errW
	detach(cmd)
	err = cmd.Start()
	outW.Close()
	errW.Close()
	if err != nil {
		outR.Close()
		errR.Close()
		return err
	}
	go func() {
		io.Copy(stdin, s.ch)
		stdin.Close()
	}()
	outputs.Go(func() { drain(s.ch, outR, p.exited); outR.Close() })
	outputs.Go(func() { drain(s.ch.Stderr(), errR, p.exited); errR.Close() })
	return nil
}

// drain 把 r 抄到 w 直到读完。命令退出（exited 关闭）以后，r 连续 outputGrace 没有新内容就不再等：
// 命令留下的后台进程可能一直拿着管道或终端不关。
func drain(w io.Writer, r io.Reader, exited <-chan struct{}) {
	var idleSince atomic.Int64
	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 32<<10)
		for {
			idleSince.Store(time.Now().UnixNano())
			n, err := r.Read(buf)
			idleSince.Store(0)
			if n > 0 {
				if _, werr := w.Write(buf[:n]); werr != nil {
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	select {
	case <-done:
		return
	case <-exited:
	}
	exitedAt := time.Now()
	t := time.NewTicker(outputGrace / 10)
	defer t.Stop()
	for {
		select {
		case <-done:
			return
		case now := <-t.C:
			since := idleSince.Load()
			if since == 0 {
				continue
			}
			from := time.Unix(0, since)
			if from.Before(exitedAt) {
				from = exitedAt
			}
			if now.Sub(from) >= outputGrace {
				return
			}
		}
	}
}
