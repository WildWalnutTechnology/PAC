// Package userenv 给出本机用户登录 shell 里的环境：pac-node 由 App 或 launchd 拉起时自己的 PATH 很短，
// 经它跑的命令（SSH 会话、设备通道的 exec 和终端）都要用这一份，才找得到 Homebrew、nvm 装的程序。
package userenv

import (
	"sync"
	"time"
)

const ttl = 3 * time.Minute

// Env 是命令的运行环境：本机用户的登录 shell、家目录和登录 shell 里的环境变量。
type Env struct {
	Shell string
	Home  string
	Vars  []string
}

// Cache 记住 Env，最多三分钟重取一次（取一次要跑一遍登录 shell）。
type Cache struct {
	mu sync.Mutex
	at time.Time
	v  Env
}

func (c *Cache) Get() Env {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.at.IsZero() || time.Since(c.at) > ttl {
		c.v, c.at = Load(), time.Now()
	}
	return c.v
}

var shared Cache

// Forget 丢掉记住的环境，下次重取。
func Forget() {
	shared.mu.Lock()
	shared.at = time.Time{}
	shared.mu.Unlock()
}

// Vars 是进程自己的环境再叠上登录 shell 的环境（同名的以登录 shell 为准）。
// 进程自己的那些（PAC_* 之类）留着；PATH 这类换成用户平时在终端里的。
func Vars(own []string) []string {
	return append(append([]string(nil), own...), shared.Get().Vars...)
}
