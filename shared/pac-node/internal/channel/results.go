package channel

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/caps"
)

// ResultTTL 是已完成调用的结果保留多久（2.6「调用不重复」）。
const ResultTTL = 24 * time.Hour

// StoredResult 是 Result 消息的内容。
type StoredResult struct {
	Status       string   `json:"status"`
	ResultJSON   string   `json:"result_json,omitempty"`
	ErrorCode    string   `json:"error_code,omitempty"`
	ErrorMessage string   `json:"error_message,omitempty"`
	StreamIDs    []string `json:"stream_ids,omitempty"`
}

// Entry 是一次调用的记录。
type Entry struct {
	CallID string        `json:"call_id"`
	Cap    string        `json:"cap"`
	At     time.Time     `json:"at"`
	Result *StoredResult `json:"result,omitempty"`
	// 有产物要上传、但上传没成功时，Result 为空，Pending 为真。
	// 云电脑用同一个 callId 再调用时重新上传，不重新执行（不会重拍一张照片）。
	Output   *caps.Output `json:"output,omitempty"`
	StreamID string       `json:"stream_id,omitempty"`
	Partial  any          `json:"partial,omitempty"` // 上传前已有的结果字段
	Pending  bool         `json:"pending,omitempty"`
}

// ResultCache 按 call_id 保存已完成调用的结果 24 小时，持久化到状态目录的一个 JSON 文件。
type ResultCache struct {
	path string
	ttl  time.Duration
	now  func() time.Time

	mu sync.Mutex
	m  map[string]*Entry
}

// OpenResultCache 打开 stateDir/results.json。
func OpenResultCache(stateDir string) (*ResultCache, error) {
	c := &ResultCache{path: filepath.Join(stateDir, "results.json"), ttl: ResultTTL, now: time.Now, m: map[string]*Entry{}}
	b, err := os.ReadFile(c.path)
	if err == nil {
		var list []*Entry
		if json.Unmarshal(b, &list) == nil {
			for _, e := range list {
				c.m[e.CallID] = e
			}
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	c.mu.Lock()
	c.pruneLocked()
	c.mu.Unlock()
	return c, nil
}

// Get 返回未过期的记录（拷贝）。
func (c *ResultCache) Get(callID string) (*Entry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[callID]
	if !ok || c.now().Sub(e.At) > c.ttl {
		return nil, false
	}
	cp := *e
	return &cp, true
}

// Put 保存一条记录并写盘。
func (c *ResultCache) Put(e *Entry) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e.At.IsZero() {
		e.At = c.now()
	}
	cp := *e
	c.m[e.CallID] = &cp
	c.pruneLocked()
	return c.saveLocked()
}

// Len 返回记录数。
func (c *ResultCache) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.m)
}

func (c *ResultCache) pruneLocked() {
	for id, e := range c.m {
		if c.now().Sub(e.At) > c.ttl {
			if e.Output != nil && e.Output.Temp {
				os.Remove(e.Output.Path)
			}
			delete(c.m, id)
		}
	}
}

func (c *ResultCache) saveLocked() error {
	list := make([]*Entry, 0, len(c.m))
	for _, e := range c.m {
		list = append(list, e)
	}
	b, err := json.Marshal(list)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(c.path), 0o700); err != nil {
		return err
	}
	tmp := c.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, c.path)
}
