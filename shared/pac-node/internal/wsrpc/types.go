package wsrpc

import "encoding/json"

type Request struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type Response struct {
	ID     string    `json:"id"`
	Result any       `json:"result,omitempty"`
	Error  *RPCError `json:"error,omitempty"`
}

type RPCError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *RPCError) Error() string { return e.Code + ": " + e.Message }

type PingResult struct {
	Version      string   `json:"version"`
	OS           string   `json:"os"`
	Arch         string   `json:"arch"`
	Capabilities []string `json:"capabilities"`
	HasRipgrep   bool     `json:"hasRipgrep"`
	Shell        string   `json:"shell"`
	Tools        []string `json:"tools"`
}

type ReadParams struct {
	Root      string `json:"root"`
	Path      string `json:"path"`
	StartLine int    `json:"startLine,omitempty"`
	EndLine   int    `json:"endLine,omitempty"`
}

type ReadResult struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	StartLine  int    `json:"startLine"`
	EndLine    int    `json:"endLine"`
	TotalLines int    `json:"totalLines"`
	Truncated  bool   `json:"truncated"`
	Etag       string `json:"etag"`
	EOL        string `json:"eol"`
	SizeBytes  int64  `json:"sizeBytes"`
}

type ReadManyItem struct {
	Path      string `json:"path"`
	StartLine int    `json:"startLine,omitempty"`
	EndLine   int    `json:"endLine,omitempty"`
}

type ReadManyParams struct {
	Root  string         `json:"root"`
	Files []ReadManyItem `json:"files"`
}

type ReadManyEntry struct {
	Path  string      `json:"path"`
	File  *ReadResult `json:"file,omitempty"`
	Error string      `json:"error,omitempty"`
}

type ReadManyResult struct {
	Files []ReadManyEntry `json:"files"`
}

type EditHunk struct {
	OldText string `json:"oldText"`
	NewText string `json:"newText"`
	// ReplaceAll：oldText 出现多次时全部替换，而不是报 edit_ambiguous。
	ReplaceAll bool `json:"replaceAll,omitempty"`
}

type EditParams struct {
	Root         string     `json:"root"`
	Path         string     `json:"path"`
	Edits        []EditHunk `json:"edits"`
	ExpectedEtag string     `json:"expectedEtag,omitempty"`
}

type EditResult struct {
	Path         string `json:"path"`
	Etag         string `json:"etag"`
	EOL          string `json:"eol"`
	AppliedEdits int    `json:"appliedEdits"`
	SizeBytes    int64  `json:"sizeBytes"`
}

type WriteParams struct {
	Root      string `json:"root"`
	Path      string `json:"path"`
	Content   string `json:"content"`
	Overwrite *bool  `json:"overwrite,omitempty"`
}

type WriteResult struct {
	Path      string `json:"path"`
	Etag      string `json:"etag"`
	SizeBytes int64  `json:"sizeBytes"`
}

type SearchParams struct {
	Root       string `json:"root"`
	Pattern    string `json:"pattern"`
	SubPath    string `json:"subPath,omitempty"`
	Glob       string `json:"glob,omitempty"`
	Literal    bool   `json:"literal,omitempty"`
	MaxResults int    `json:"maxResults,omitempty"`
}

type SearchMatch struct {
	File    string `json:"file"`
	Line    int    `json:"line"`
	Column  int    `json:"column"`
	Preview string `json:"preview"`
}

type SearchResult struct {
	Matches   []SearchMatch `json:"matches"`
	Truncated bool          `json:"truncated"`
	Engine    string        `json:"engine"`
}

type GlobParams struct {
	Root     string `json:"root"`
	Pattern  string `json:"pattern,omitempty"`
	SubPath  string `json:"subPath,omitempty"`
	MaxDepth int    `json:"maxDepth,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	SortBy   string `json:"sortBy,omitempty"`
}

type GlobFileEntry struct {
	Path      string `json:"path"`
	MtimeMs   int64  `json:"mtimeMs"`
	SizeBytes int64  `json:"sizeBytes"`
}

type GlobResult struct {
	Files     []string        `json:"files"`
	Entries   []GlobFileEntry `json:"entries,omitempty"`
	IsGitRepo *bool           `json:"isGitRepo,omitempty"`
	Truncated bool            `json:"truncated"`
}

type SyncStateParams struct {
	Root      string `json:"root"`
	CloneFrom string `json:"cloneFrom,omitempty"`
}

type SyncStateResult struct {
	Exists       bool   `json:"exists"`
	Root         string `json:"root"`
	EpochID      string `json:"epochId,omitempty"`
	ClonedFrom   string `json:"clonedFrom,omitempty"`
	PlatformRoot string `json:"platformRoot"`
}

type SyncApplyParams struct {
	Root         string   `json:"root"`
	TarGzBase64  string   `json:"tarGzBase64,omitempty"`
	DeletedPaths []string `json:"deletedPaths,omitempty"`
	EpochID      string   `json:"epochId"`
}

type SyncApplyResult struct {
	Root         string `json:"root"`
	EpochID      string `json:"epochId"`
	Extracted    int    `json:"extracted"`
	Deleted      int    `json:"deleted"`
	DurationMs   int64  `json:"durationMs"`
	PlatformRoot string `json:"platformRoot"`
}

type ExecStartParams struct {
	RequestID string            `json:"requestId,omitempty"`
	Root      string            `json:"root"`
	Cwd       string            `json:"cwd,omitempty"`
	Command   string            `json:"command"`
	Env       map[string]string `json:"env,omitempty"`
	WaitSec   int               `json:"waitSec,omitempty"`
}

type ExecStatusParams struct {
	JobID      string `json:"jobId"`
	WaitSec    int    `json:"waitSec,omitempty"`
	ByteOffset int64  `json:"byteOffset,omitempty"`
	MaxBytes   int    `json:"maxBytes,omitempty"`
}

type ExecCancelParams struct {
	JobID string `json:"jobId"`
}

type ExecJobResult struct {
	JobID      string `json:"jobId"`
	Status     string `json:"status"` // "running" | "exited" | "cancelled" | "failed"
	ExitCode   *int   `json:"exitCode,omitempty"`
	DurationMs int64  `json:"durationMs"`
	Output     string `json:"output"`
	ByteOffset int64  `json:"byteOffset"`
	TotalBytes int64  `json:"totalBytes"`
	EOF        bool   `json:"eof"`
	PID        int    `json:"pid,omitempty"`
	Cwd        string `json:"cwd,omitempty"`
}
