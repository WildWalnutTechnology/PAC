package wsrpc

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"runtime"
	"sync"

	"github.com/wuzihuang/pac/pac-node/internal/version"
)

type Server struct {
	jobs    *JobManager
	writeMu sync.Mutex
}

func NewServer() *Server {
	return &Server{jobs: NewJobManager()}
}

func (s *Server) Serve(ctx context.Context, r io.Reader, w io.Writer) error {
	scanner := bufio.NewScanner(r)
	// Allow up to 64 MiB NDJSON lines (for base64 tar.gz sync bundles).
	scanner.Buffer(make([]byte, 64*1024), 64*1024*1024)

	var wg sync.WaitGroup
	for scanner.Scan() {
		select {
		case <-ctx.Done():
			wg.Wait()
			return nil
		default:
		}
		line := append([]byte(nil), scanner.Bytes()...)
		if len(line) == 0 {
			continue
		}
		var req Request
		if err := json.Unmarshal(line, &req); err != nil {
			s.writeResponse(w, Response{
				Error: &RPCError{Code: "parse_error", Message: err.Error()},
			})
			continue
		}
		wg.Add(1)
		go func(rq Request) {
			defer wg.Done()
			res, err := s.dispatch(rq.Method, rq.Params)
			resp := Response{ID: rq.ID}
			if err != nil {
				var rpcErr *RPCError
				if errors.As(err, &rpcErr) {
					resp.Error = rpcErr
				} else {
					resp.Error = &RPCError{Code: "internal_error", Message: err.Error()}
				}
			} else {
				resp.Result = res
			}
			s.writeResponse(w, resp)
		}(req)
	}
	wg.Wait()
	return scanner.Err()
}

func (s *Server) writeResponse(w io.Writer, resp Response) {
	data, err := json.Marshal(resp)
	if err != nil {
		return
	}
	data = append(data, '\n')
	s.writeMu.Lock()
	_, _ = w.Write(data)
	s.writeMu.Unlock()
}

func (s *Server) dispatch(method string, raw json.RawMessage) (any, error) {
	switch method {
	case "ws.ping":
		tools := []string{}
		hasRipgrep := false
		for _, name := range []string{"git", "node", "pnpm", "python3", "go", "rg", "docker", "xcodebuild", "powershell"} {
			if _, err := exec.LookPath(name); err == nil {
				tools = append(tools, name)
				hasRipgrep = hasRipgrep || name == "rg"
			}
		}
		return &PingResult{
			Version: version.Version,
			OS:      runtime.GOOS,
			Arch:    runtime.GOARCH,
			Capabilities: []string{
				"ws.read", "ws.read_many", "ws.edit", "ws.write",
				"ws.search", "ws.glob",
				"ws.sync_state", "ws.sync_apply",
				"ws.exec_start", "ws.exec_status", "ws.exec_cancel", "exec_receipt",
			},
			HasRipgrep: hasRipgrep,
			Shell:      shell,
			Tools:      tools,
		}, nil
	case "ws.read":
		var p ReadParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleRead(p)
	case "ws.read_many":
		var p ReadManyParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleReadMany(p)
	case "ws.edit":
		var p EditParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleEdit(p)
	case "ws.write":
		var p WriteParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleWrite(p)
	case "ws.search":
		var p SearchParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleSearch(p)
	case "ws.glob":
		var p GlobParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleGlob(p)
	case "ws.sync_state":
		var p SyncStateParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleSyncState(p)
	case "ws.sync_apply":
		var p SyncApplyParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return handleSyncApply(p)
	case "ws.exec_start":
		var p ExecStartParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return s.jobs.Start(p)
	case "ws.exec_status":
		var p ExecStatusParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return s.jobs.Status(p)
	case "ws.exec_cancel":
		var p ExecCancelParams
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, &RPCError{Code: "invalid_params", Message: err.Error()}
		}
		return s.jobs.Cancel(p)
	default:
		return nil, &RPCError{Code: "method_not_found", Message: "unknown method: " + method}
	}
}
