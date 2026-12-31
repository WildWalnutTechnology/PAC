package tunnel

import (
	"net/url"
	"os"
	"sync"

	"tailscale.com/net/tshttpproxy"
)

// proxyEnvVars 是 Go 和 tshttpproxy 会读的系统代理变量。
var proxyEnvVars = []string{
	"HTTP_PROXY", "http_proxy",
	"HTTPS_PROXY", "https_proxy",
	"ALL_PROXY", "all_proxy",
}

var disableProxyOnce sync.Once

// DisableSystemProxy 让 tsnet 访问 headscale 和 DERP 时不走系统代理（ARCHITECTURE 1.5）。
//
// 本机设了 HTTPS_PROXY（常见于国内的代理软件）时，tsnet 会把控制连接和 DERP 的
// TLS 交给那个代理，代理多半不支持 DERP 的升级握手，结果 TLS 失败、连不上。
// 第一跳本来就要自己打洞或走 DERP 443，不应该经过第三方代理。
// 设 PAC_NODE_USE_SYSTEM_PROXY=1 可以保留系统代理（排障用）。
func DisableSystemProxy() {
	if os.Getenv("PAC_NODE_USE_SYSTEM_PROXY") == "1" {
		return
	}
	disableProxyOnce.Do(func() {
		for _, name := range proxyEnvVars {
			os.Unsetenv(name)
		}
		// tshttpproxy 只在第一次用时读环境变量，这里抢先给它一个「不用代理」的函数。
		_ = tshttpproxy.SetProxyFunc(func(*url.URL) (*url.URL, error) { return nil, nil })
	})
}
