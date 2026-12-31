package grants

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Source 是调用来源：哪个线程、哪个 Bot、谁发起的。
type Source struct {
	ThreadID  string `json:"thread_id,omitempty"`
	BotID     string `json:"bot_id,omitempty"`
	Initiator string `json:"initiator,omitempty"`
}

// UsageRecord 是使用记录的一行。只记时间、来源、动作、结果，不记内容。
type UsageRecord struct {
	Time      string  `json:"time"`
	Cap       string  `json:"cap"`
	CallID    string  `json:"call_id"`
	Source    *Source `json:"source,omitempty"`
	Status    string  `json:"status"`
	ErrorCode string  `json:"error_code,omitempty"`
}

// UsageLog 是只追加的 JSONL 文件。
type UsageLog struct {
	path string
	mu   sync.Mutex
}

// NewUsageLog 在 stateDir/usage.jsonl 记录。
func NewUsageLog(stateDir string) *UsageLog {
	return &UsageLog{path: filepath.Join(stateDir, "usage.jsonl")}
}

// Path 返回文件路径。
func (l *UsageLog) Path() string { return l.path }

// Append 追加一行。时间为空时填当前时间。
func (l *UsageLog) Append(r UsageRecord) error {
	if r.Time == "" {
		r.Time = time.Now().UTC().Format(time.RFC3339Nano)
	}
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(l.path), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(b, '\n'))
	return err
}
