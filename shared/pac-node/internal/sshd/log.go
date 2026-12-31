package sshd

import (
	"encoding/json"
	"os"
	"sync"
	"time"
)

const maxLogBytes = 1 << 20

// Event 是活动记录的一行。Session 不带点的是一条连接，带点的（连接号.序号）是连接里的一次命令、终端或 sftp。
type Event struct {
	Time    string `json:"time"`
	Event   string `json:"event"`
	Session string `json:"session,omitempty"`
	Peer    string `json:"peer,omitempty"`
	Tag     string `json:"tag,omitempty"`
	Remote  string `json:"remote,omitempty"`
	// Via 只在经隐私网关进来时写（"gateway"）；这时 Remote 是本机套接字，不是地址。
	Via     string `json:"via,omitempty"`
	Command string `json:"command,omitempty"`
	Reason  string `json:"reason,omitempty"`
	Exit    *int   `json:"exit,omitempty"`
	// 文件传输（event 是 file）：方向（upload、download）、设备上的路径、传了多少字节。只记这三样，不记内容。
	Direction string `json:"direction,omitempty"`
	Path      string `json:"path,omitempty"`
	Bytes     *int64 `json:"bytes,omitempty"`
}

// ActivityLog 把活动一行一个 JSON 追加到文件，约 1 MB 时把旧的挪到 path.1。Path 为空时不记。
type ActivityLog struct {
	Path string

	mu sync.Mutex
}

func (l *ActivityLog) Write(e Event) {
	if l == nil || l.Path == "" {
		return
	}
	e.Time = time.Now().UTC().Format(time.RFC3339)
	b, err := json.Marshal(e)
	if err != nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if fi, err := os.Stat(l.Path); err == nil && fi.Size()+int64(len(b)) > maxLogBytes {
		os.Rename(l.Path, l.Path+".1")
	}
	f, err := os.OpenFile(l.Path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	f.Write(append(b, '\n'))
	f.Close()
}
