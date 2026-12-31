package caps

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/userenv"
)

func init() {
	register(Handler{Name: "exec", Run: execCmd})
}

// MaxOutput 是 stdout、stderr 各自最多保留的字节数。
const MaxOutput = 1 << 20

// ExecArgs 是 exec 的参数。cmd 是参数数组，或交给 shell 的一行命令。
type ExecArgs struct {
	Cmd   json.RawMessage   `json:"cmd"`
	Cwd   string            `json:"cwd,omitempty"`
	Env   map[string]string `json:"env,omitempty"`
	Stdin string            `json:"stdin,omitempty"`
}

// ExecResult 是 exec 的结果。退出码非零也算调用成功（status ok），由调用方看 exit_code。
type ExecResult struct {
	ExitCode        int    `json:"exit_code"`
	Stdout          string `json:"stdout"`
	Stderr          string `json:"stderr"`
	StdoutTruncated bool   `json:"stdout_truncated,omitempty"`
	StderrTruncated bool   `json:"stderr_truncated,omitempty"`
	DurationMs      int64  `json:"duration_ms"`
	Cwd             string `json:"cwd"`
}

func execCmd(ctx context.Context, c *Call) (*Outcome, error) {
	var a ExecArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	var argv []string
	var line string
	if len(a.Cmd) == 0 {
		return nil, Errf("bad_args", "cmd is required")
	}
	if err := json.Unmarshal(a.Cmd, &argv); err != nil {
		if err := json.Unmarshal(a.Cmd, &line); err != nil {
			return nil, Errf("bad_args", "cmd must be a string or an array of strings")
		}
	}
	cwd, err := c.Grants.ResolveWorkdir(a.Cwd)
	if err != nil {
		return nil, AsError(err, "denied")
	}
	if line != "" || argv == nil {
		if err := c.Grants.CheckShell(line); err != nil {
			return nil, AsError(err, "denied")
		}
		if runtime.GOOS == "windows" {
			argv = []string{"cmd", "/C", line}
		} else {
			argv = []string{"/bin/sh", "-c", line}
		}
	} else {
		resolved, _ := exec.LookPath(argv[0])
		if err := c.Grants.CheckArgv(argv, resolved); err != nil {
			return nil, AsError(err, "denied")
		}
	}

	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = cwd
	cmd.Env = userenv.Vars(os.Environ())
	for k, v := range a.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	if a.Stdin != "" {
		cmd.Stdin = stringsReader(a.Stdin)
	}
	stdout, stderr := &capWriter{max: MaxOutput}, &capWriter{max: MaxOutput}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	setProcessGroup(cmd)

	start := time.Now()
	if err := cmd.Start(); err != nil {
		return nil, Errf("exec_failed", "%v", err)
	}
	waitc := make(chan error, 1)
	go func() { waitc <- cmd.Wait() }()
	var werr error
	select {
	case werr = <-waitc:
	case <-ctx.Done():
		killProcessGroup(cmd)
		<-waitc
		return nil, ctx.Err()
	}
	res := ExecResult{
		Stdout: stdout.buf.String(), Stderr: stderr.buf.String(),
		StdoutTruncated: stdout.truncated, StderrTruncated: stderr.truncated,
		DurationMs: time.Since(start).Milliseconds(), Cwd: cwd,
	}
	if werr != nil {
		var ee *exec.ExitError
		if !errors.As(werr, &ee) {
			return nil, Errf("exec_failed", "%v", werr)
		}
		res.ExitCode = ee.ExitCode()
	}
	return &Outcome{Result: res}, nil
}
