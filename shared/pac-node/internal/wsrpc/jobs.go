package wsrpc

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

const defaultMaxLogChunk = 128 * 1024

var (
	requestIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
	jobIDPattern     = regexp.MustCompile(`^job_([0-9a-f]{16}|[0-9a-f]{32})$`)
)

type jobMeta struct {
	JobID       string `json:"jobId"`
	RequestHash string `json:"requestHash,omitempty"`
	OwnerPID    int    `json:"ownerPid,omitempty"`
	Status      string `json:"status"`
	ExitCode    *int   `json:"exitCode,omitempty"`
	PID         int    `json:"pid"`
	Cwd         string `json:"cwd"`
	StartedAt   int64  `json:"startedAtMs"`
	FinishedAt  int64  `json:"finishedAtMs,omitempty"`
}

type managedJob struct {
	mu   sync.Mutex
	meta jobMeta
	done chan struct{}
}

type JobManager struct {
	mu      sync.Mutex
	baseDir string
	dirErr  error
	jobs    map[string]*managedJob
}

func NewJobManager() *JobManager {
	dir, err := filepath.Abs(filepath.Join(os.TempDir(), "pac-wsrpc-jobs"))
	// Never trust process IDs or output paths in another user's temp directory.
	if err == nil {
		err = os.MkdirAll(dir, 0o700)
	}
	if err == nil {
		var info os.FileInfo
		info, err = os.Lstat(dir)
		if err == nil && (!info.IsDir() || !privateJobDir(info)) {
			err = fmt.Errorf("unsafe job directory: %s", dir)
		}
	}
	return &JobManager{
		baseDir: dir,
		dirErr:  err,
		jobs:    make(map[string]*managedJob),
	}
}

func newJobID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "job_" + hex.EncodeToString(b[:])
}

func (m *JobManager) metaPath(jobID string) string {
	return filepath.Join(m.baseDir, jobID+".json")
}

func (m *JobManager) logPath(jobID string) string {
	return filepath.Join(m.baseDir, jobID+".log")
}

func (m *JobManager) exitPath(meta jobMeta) string {
	return filepath.Join(m.baseDir, fmt.Sprintf("%s.%d.exit", meta.JobID, meta.StartedAt))
}

// Linking the complete initial record is the cross-process commit point.
// A second SSH session must see either this record or its later replacement,
// never a partially written receipt or permission to start the command again.
func (m *JobManager) reserve(meta jobMeta) error {
	data, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(m.baseDir, ".receipt-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.Write(data)
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Link(f.Name(), m.metaPath(meta.JobID))
}

func (m *JobManager) persistMeta(meta jobMeta) {
	data, err := json.Marshal(meta)
	if err != nil {
		return
	}
	_ = atomicWriteFile(m.metaPath(meta.JobID), data, 0o600)
}

func (m *JobManager) Start(p ExecStartParams) (*ExecJobResult, error) {
	if p.RequestID != "" && !requestIDPattern.MatchString(p.RequestID) {
		return nil, &RPCError{Code: "invalid_argument", Message: "invalid requestId"}
	}
	if m.dirErr != nil {
		return nil, &RPCError{Code: "io_error", Message: m.dirErr.Error()}
	}
	if p.Command == "" {
		return nil, &RPCError{Code: "invalid_argument", Message: "command is required"}
	}
	workDir := ""
	var err error
	if p.Cwd != "" {
		workDir, _, err = resolveSafePath(p.Root, p.Cwd)
	} else {
		workDir, err = expandRoot(p.Root)
	}
	if err != nil {
		return nil, err
	}
	exitFile := ""
	meta := jobMeta{Status: "running", Cwd: workDir, StartedAt: time.Now().UnixMilli()}
	if p.RequestID != "" {
		meta.JobID = "job_" + p.RequestID
		meta.OwnerPID = os.Getpid()
		identity := p
		identity.WaitSec = 0
		raw, err := json.Marshal(identity)
		if err != nil {
			return nil, &RPCError{Code: "invalid_argument", Message: err.Error()}
		}
		meta.RequestHash = fmt.Sprintf("%x", sha256.Sum256(raw))
		if err := m.reserve(meta); os.IsExist(err) {
			existing, err := m.loadMeta(meta.JobID)
			if err != nil {
				return nil, err
			}
			if existing.RequestHash != meta.RequestHash {
				return nil, &RPCError{Code: "request_conflict", Message: "requestId already used for a different command"}
			}
			return m.Status(ExecStatusParams{JobID: meta.JobID, WaitSec: p.WaitSec})
		} else if err != nil {
			return nil, &RPCError{Code: "io_error", Message: err.Error()}
		}
		exitFile = m.exitPath(meta)
	} else {
		meta.JobID = newJobID()
	}
	startFailed := func() {
		if p.RequestID == "" {
			return
		}
		meta.Status = "failed"
		meta.FinishedAt = time.Now().UnixMilli()
		m.persistMeta(meta)
	}
	if info, statErr := os.Stat(workDir); statErr != nil || !info.IsDir() {
		startFailed()
		return nil, &RPCError{Code: "not_found", Message: fmt.Sprintf("working directory not found: %s", workDir)}
	}
	logFile, err := os.OpenFile(m.logPath(meta.JobID), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		startFailed()
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}

	cmd, err := buildShellCommand(p.Command, exitFile)
	if err != nil {
		_ = logFile.Close()
		startFailed()
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	cmd.Dir = workDir
	cmd.Stdout = logFile
	cmd.Stderr = logFile

	env := os.Environ()
	defaults := map[string]string{
		"CI":        "1",
		"TERM":      "dumb",
		"PAGER":     "cat",
		"GIT_PAGER": "cat",
	}
	for k, v := range defaults {
		env = append(env, k+"="+v)
	}
	for k, v := range p.Env {
		env = append(env, k+"="+v)
	}
	cmd.Env = env

	err = cmd.Start()
	for _, f := range cmd.ExtraFiles {
		_ = f.Close()
	}
	if err != nil {
		_ = logFile.Close()
		startFailed()
		return nil, &RPCError{Code: "exec_failed", Message: err.Error()}
	}

	meta.PID = cmd.Process.Pid
	mj := &managedJob{
		meta: meta,
		done: make(chan struct{}),
	}
	m.persistMeta(mj.meta)
	m.mu.Lock()
	m.jobs[meta.JobID] = mj
	m.mu.Unlock()

	go func() {
		waitErr := cmd.Wait()
		_ = logFile.Close()
		code := 0
		if waitErr != nil {
			if ee, ok := waitErr.(*exec.ExitError); ok {
				code = ee.ExitCode()
			} else {
				code = 1
			}
		}
		mj.mu.Lock()
		if mj.meta.Status != "cancelled" {
			mj.meta.Status = "exited"
		}
		mj.meta.ExitCode = &code
		mj.meta.FinishedAt = time.Now().UnixMilli()
		metaCopy := mj.meta
		mj.mu.Unlock()
		m.persistMeta(metaCopy)
		close(mj.done)
	}()

	return m.Status(ExecStatusParams{JobID: meta.JobID, WaitSec: p.WaitSec})
}

func (m *JobManager) loadMeta(jobID string) (jobMeta, error) {
	var meta jobMeta
	data, err := os.ReadFile(m.metaPath(jobID))
	if os.IsNotExist(err) {
		return meta, &RPCError{Code: "not_found", Message: "job not found: " + jobID}
	}
	if err != nil {
		return meta, &RPCError{Code: "io_error", Message: err.Error()}
	}
	if json.Unmarshal(data, &meta) != nil || meta.JobID != jobID {
		return meta, &RPCError{Code: "io_error", Message: "invalid job receipt"}
	}
	if meta.Status != "running" {
		return meta, nil
	}
	pid := meta.PID
	if pid == 0 {
		pid = meta.OwnerPID // Reserved but not yet started.
	}
	// Check liveness first so that a just-exited shell's final write is
	// visible. A completed receipt takes precedence over a recycled pid.
	alive := isProcessAlive(pid)
	if meta.RequestHash != "" {
		if code, at, ok := readShellExit(m.exitPath(meta)); ok {
			meta.Status = "exited"
			meta.ExitCode = &code
			meta.FinishedAt = at
			return meta, nil
		}
	}
	if alive {
		return meta, nil
	}
	// The owning ws-rpc may have gone away before persisting its Wait.
	// Don't overwrite a concurrent final receipt, or invent an exit code.
	var final jobMeta
	if data, err := os.ReadFile(m.metaPath(jobID)); err == nil && json.Unmarshal(data, &final) == nil && final.JobID == jobID && final.Status != "running" {
		return final, nil
	}
	meta.Status = "failed"
	meta.FinishedAt = time.Now().UnixMilli()
	return meta, nil
}

func (m *JobManager) Status(p ExecStatusParams) (*ExecJobResult, error) {
	if !jobIDPattern.MatchString(p.JobID) {
		return nil, &RPCError{Code: "invalid_argument", Message: "invalid jobId"}
	}
	if m.dirErr != nil {
		return nil, &RPCError{Code: "io_error", Message: m.dirErr.Error()}
	}
	m.mu.Lock()
	mj := m.jobs[p.JobID]
	m.mu.Unlock()

	waitSec := max(0, min(p.WaitSec, 30))

	if mj != nil && waitSec > 0 {
		select {
		case <-mj.done:
		case <-time.After(time.Duration(waitSec) * time.Second):
		}
	}

	var meta jobMeta
	if mj != nil {
		mj.mu.Lock()
		meta = mj.meta
		mj.mu.Unlock()
	} else {
		// Honour a status wait after reconnect without another network round trip.
		deadline := time.Now().Add(time.Duration(waitSec) * time.Second)
		for {
			var err error
			meta, err = m.loadMeta(p.JobID)
			if err != nil {
				return nil, err
			}
			remaining := time.Until(deadline)
			if meta.Status != "running" || remaining <= 0 {
				break
			}
			time.Sleep(min(remaining, 100*time.Millisecond))
		}
	}

	maxBytes := p.MaxBytes
	if maxBytes <= 0 || maxBytes > 512*1024 {
		maxBytes = defaultMaxLogChunk
	}
	output, nextOffset, totalBytes := readLogSlice(m.logPath(p.JobID), p.ByteOffset, maxBytes)
	endMs := meta.FinishedAt
	if endMs == 0 {
		endMs = time.Now().UnixMilli()
	}
	eof := meta.Status != "running" && nextOffset >= totalBytes

	return &ExecJobResult{
		JobID:      meta.JobID,
		Status:     meta.Status,
		ExitCode:   meta.ExitCode,
		DurationMs: endMs - meta.StartedAt,
		Output:     output,
		ByteOffset: nextOffset,
		TotalBytes: totalBytes,
		EOF:        eof,
		PID:        meta.PID,
		Cwd:        meta.Cwd,
	}, nil
}

func (m *JobManager) Cancel(p ExecCancelParams) (*ExecJobResult, error) {
	if !jobIDPattern.MatchString(p.JobID) {
		return nil, &RPCError{Code: "invalid_argument", Message: "invalid jobId"}
	}
	if m.dirErr != nil {
		return nil, &RPCError{Code: "io_error", Message: m.dirErr.Error()}
	}
	m.mu.Lock()
	mj := m.jobs[p.JobID]
	m.mu.Unlock()

	var pid int
	if mj != nil {
		mj.mu.Lock()
		if mj.meta.Status == "running" {
			pid = mj.meta.PID
			mj.meta.Status = "cancelled"
			m.persistMeta(mj.meta)
		}
		mj.mu.Unlock()
	} else {
		meta, err := m.loadMeta(p.JobID)
		if err != nil {
			return nil, err
		}
		if meta.Status == "running" && meta.PID > 0 {
			pid = meta.PID
			meta.Status = "cancelled"
			meta.FinishedAt = time.Now().UnixMilli()
			m.persistMeta(meta)
		}
	}
	if pid > 0 {
		_ = killProcessGroup(pid)
	}
	if mj != nil {
		select {
		case <-mj.done:
		case <-time.After(1500 * time.Millisecond):
		}
	}
	return m.Status(ExecStatusParams{JobID: p.JobID, ByteOffset: 0})
}

func readLogSlice(logPath string, offset int64, maxBytes int) (string, int64, int64) {
	f, err := os.Open(logPath)
	if err != nil {
		return "", offset, 0
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", offset, 0
	}
	total := info.Size()
	if offset < 0 {
		offset = 0
	}
	if offset >= total {
		return "", total, total
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return "", offset, total
	}
	buf := make([]byte, maxBytes)
	n, _ := f.Read(buf)
	return string(buf[:n]), offset + int64(n), total
}
