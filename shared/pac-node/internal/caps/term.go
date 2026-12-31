package caps

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"runtime"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/userenv"
)

func init() {
	register(Handler{Name: "exec.stream", Run: func(ctx context.Context, c *Call) (*Outcome, error) { return runStream(ctx, c, false) }})
	register(Handler{Name: "terminal.open", Supported: ptySupported, Run: func(ctx context.Context, c *Call) (*Outcome, error) { return runStream(ctx, c, true) }})
}

// StreamArgs 是 exec.stream 和 terminal.open 的参数。
type StreamArgs struct {
	ExecArgs
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
}

// StreamResult 是 exec.stream、terminal.open 的结果。输出已经实时走了终端流，这里只留最后一段。
type StreamResult struct {
	ExitCode   int    `json:"exit_code"`
	Signal     string `json:"signal,omitempty"`
	DurationMs int64  `json:"duration_ms"`
	Cwd        string `json:"cwd"`
	StreamID   string `json:"stream_id"`
	BytesOut   int64  `json:"bytes_out"`
	Tail       string `json:"tail"` // 输出的最后 4 KiB（stdout 和 stderr 混在一起）
}

const tailSize = 4 << 10

type tailBuf struct {
	mu  sync.Mutex
	buf []byte
	n   int64
}

func (t *tailBuf) add(p []byte) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.n += int64(len(p))
	t.buf = append(t.buf, p...)
	if len(t.buf) > tailSize {
		t.buf = append([]byte(nil), t.buf[len(t.buf)-tailSize:]...)
	}
}

// prepareCommand 按授权检查命令并建好 exec.Cmd（工作目录、环境变量）。
// shell 为真且没有给 cmd 时开一个交互式 shell（只给 terminal.open 用）。
func prepareCommand(c *Call, a *ExecArgs, shell bool) (*exec.Cmd, string, error) {
	cwd, err := c.Grants.ResolveWorkdir(a.Cwd)
	if err != nil {
		return nil, "", AsError(err, "denied")
	}
	var argv []string
	var line string
	if len(a.Cmd) == 0 || string(a.Cmd) == "null" || string(a.Cmd) == `""` {
		if !shell {
			return nil, "", Errf("bad_args", "cmd is required")
		}
		sh := os.Getenv("SHELL")
		if sh == "" {
			sh = "/bin/sh"
		}
		argv = []string{sh, "-l"}
	} else {
		if err := json.Unmarshal(a.Cmd, &argv); err != nil {
			if err := json.Unmarshal(a.Cmd, &line); err != nil {
				return nil, "", Errf("bad_args", "cmd must be a string or an array of strings")
			}
		}
		if line != "" || argv == nil {
			if err := c.Grants.CheckShell(line); err != nil {
				return nil, "", AsError(err, "denied")
			}
			if runtime.GOOS == "windows" {
				argv = []string{"cmd", "/C", line}
			} else {
				argv = []string{"/bin/sh", "-c", line}
			}
		} else {
			resolved, _ := exec.LookPath(argv[0])
			if err := c.Grants.CheckArgv(argv, resolved); err != nil {
				return nil, "", AsError(err, "denied")
			}
		}
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = cwd
	cmd.Env = append(userenv.Vars(os.Environ()), "PAC_CALL_ID="+c.ID)
	for k, v := range a.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	return cmd, cwd, nil
}

type streamControl struct {
	Resize []uint16 `json:"resize,omitempty"`
	Signal string   `json:"signal,omitempty"`
}

type terminalOutput struct {
	fd   int
	send func(int, []byte)
}

func (w *terminalOutput) Write(p []byte) (int, error) {
	w.send(w.fd, p)
	return len(p), nil
}

// runStream 跑一条命令，输出实时走终端流（2.5「终端流」）：
// 设备 → 云电脑的每块带 meta {"fd":1} 或 {"fd":2}（pty 时都是 1），最后一块 eof=true、meta {"exit":N}；
// 云电脑 → 设备的块是标准输入，meta 可以是 {"resize":[cols,rows]} 或 {"signal":"INT"}，eof 表示输入结束。
func runStream(ctx context.Context, c *Call, usePTY bool) (*Outcome, error) {
	var a StreamArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	cmd, cwd, err := prepareCommand(c, &a.ExecArgs, usePTY)
	if err != nil {
		return nil, err
	}
	if c.Streams == nil || c.StreamID == nil {
		return nil, Errf("unsupported", "no data streams")
	}
	sid := c.StreamID(ctx, "term")
	d, err := c.Streams.Duplex(ctx, sid, `{"kind":"terminal"}`)
	if err != nil {
		return nil, Errf("stream_failed", "%v", err)
	}
	defer d.Close()

	tail := &tailBuf{}
	var sendMu sync.Mutex
	send := func(fd int, p []byte) {
		tail.add(p)
		sendMu.Lock()
		defer sendMu.Unlock()
		d.Send(append([]byte(nil), p...), `{"fd":`+string(rune('0'+fd))+`}`, false)
	}
	pump := func(r io.Reader, fd int, wg *sync.WaitGroup) {
		defer wg.Done()
		buf := make([]byte, 32<<10)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				send(fd, buf[:n])
			}
			if err != nil {
				return
			}
		}
	}

	var stdin io.WriteCloser
	var term ptyHandle
	var wg sync.WaitGroup
	start := time.Now()
	if usePTY {
		cols, rows := a.Cols, a.Rows
		if cols == 0 {
			cols = 80
		}
		if rows == 0 {
			rows = 24
		}
		cmd.Env = append(cmd.Env, "TERM=xterm-256color")
		term, err = startPTY(cmd, cols, rows)
		if err != nil {
			d.Send(nil, `{"exit":-1,"error":"start failed"}`, true)
			return nil, Errf("exec_failed", "%v", err)
		}
		stdin = term
		wg.Add(1)
		go pump(term, 1, &wg)
	} else {
		setProcessGroup(cmd)
		// Let os/exec drain both pipes before Wait returns. Calling Wait in
		// parallel with our own StdoutPipe reads can lose the final chunk.
		cmd.Stdout = &terminalOutput{fd: 1, send: send}
		cmd.Stderr = &terminalOutput{fd: 2, send: send}
		cmd.WaitDelay = 500 * time.Millisecond // a descendant can inherit an output handle
		stdin, err = cmd.StdinPipe()
		if err != nil {
			d.Send(nil, `{"exit":-1,"error":"start failed"}`, true)
			return nil, Errf("exec_failed", "%v", err)
		}
		if err := cmd.Start(); err != nil {
			d.Send(nil, `{"exit":-1,"error":"start failed"}`, true)
			return nil, Errf("exec_failed", "%v", err)
		}
	}

	// 云电脑 → 设备：标准输入和控制
	go func() {
		// Deliver the initial input before a peer can close the pipe with EOF.
		if !usePTY && a.Stdin != "" {
			_, _ = io.WriteString(stdin, a.Stdin)
		}
		for {
			f, err := d.Recv()
			if err != nil {
				return
			}
			if len(f.Data) > 0 && stdin != nil {
				stdin.Write(f.Data)
			}
			if f.Meta != "" {
				var ctl streamControl
				if json.Unmarshal([]byte(f.Meta), &ctl) == nil {
					if len(ctl.Resize) == 2 && term != nil {
						term.Resize(ctl.Resize[0], ctl.Resize[1])
					}
					if ctl.Signal != "" {
						signalProcess(cmd, ctl.Signal)
					}
				}
			}
			if f.EOF && stdin != nil && !usePTY {
				stdin.Close()
			}
		}
	}()

	waitc := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		if term != nil {
			// pty：子进程退出后读端会收到 EIO；给一点时间把剩下的输出读完。
			done := make(chan struct{})
			go func() { wg.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(500 * time.Millisecond):
			}
			term.Close()
		}
		waitc <- err
	}()
	var werr error
	select {
	case werr = <-waitc:
	case <-ctx.Done():
		killProcessGroup(cmd)
		<-waitc
		d.Send(nil, `{"exit":-1,"killed":true}`, true)
		return nil, ctx.Err()
	}
	res := StreamResult{DurationMs: time.Since(start).Milliseconds(), Cwd: cwd, StreamID: sid}
	// ErrWaitDelay means the command itself exited successfully, but an
	// inherited descriptor was still open when the drain deadline elapsed.
	if werr != nil && !errors.Is(werr, exec.ErrWaitDelay) {
		var ee *exec.ExitError
		if !errors.As(werr, &ee) {
			return nil, Errf("exec_failed", "%v", werr)
		}
		res.ExitCode = ee.ExitCode()
		res.Signal = exitSignal(ee)
	}
	tail.mu.Lock()
	res.Tail = string(bytes.ToValidUTF8(tail.buf, []byte("?")))
	res.BytesOut = tail.n
	tail.mu.Unlock()
	meta, _ := json.Marshal(map[string]any{"exit": res.ExitCode})
	sendMu.Lock()
	d.Send(nil, string(meta), true)
	sendMu.Unlock()
	return &Outcome{Result: res}, nil
}

// ptyHandle 是一个伪终端。
type ptyHandle interface {
	io.ReadWriteCloser
	Resize(cols, rows uint16) error
}
