package tunnel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"golang.org/x/net/proxy"
	"tailscale.com/net/socks5"
)

// DialFunc 拨一条连接。
type DialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// ServeSOCKS 在 ln 上提供 SOCKS5（无认证），每条连接用 dial 拨出去。ln 应当只监听回环地址。
func ServeSOCKS(ln net.Listener, dial DialFunc, logf func(string, ...any)) error {
	s := &socks5.Server{Dialer: dial, Logf: logf}
	return s.Serve(ln)
}

// DialSOCKS 经 SOCKS5 代理连到 target（host:port）。
func DialSOCKS(ctx context.Context, socksAddr, target string) (net.Conn, error) {
	d, err := proxy.SOCKS5("tcp", socksAddr, nil, &net.Dialer{Timeout: 10 * time.Second})
	if err != nil {
		return nil, err
	}
	if cd, ok := d.(proxy.ContextDialer); ok {
		return cd.DialContext(ctx, "tcp", target)
	}
	return d.Dial("tcp", target)
}

// dialRetryPause 是两次拨号之间的停顿。
const dialRetryPause = 300 * time.Millisecond

// DialRetry 在 window 时间内反复拨号，直到拨通。
//
// 云端节点的 SOCKS 每次拨号只等 5 秒，其间只发得出三个 SYN（0、1、3 秒）；
// 路径丢包时三个全丢并不少见，再拨一次通常就通了。ProxyCommand 自己重拨，
// ssh 那边就不用重试。拨不通时返回最后一次的错误和拨过的次数。
func DialRetry(ctx context.Context, window time.Duration, dial func(context.Context) (net.Conn, error)) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, window)
	defer cancel()
	for attempt := 1; ; attempt++ {
		conn, err := dial(ctx)
		if err == nil {
			return conn, nil
		}
		failed := fmt.Errorf("%w (%d attempts)", err, attempt)
		if attempt == 1 {
			failed = err
		}
		select {
		case <-ctx.Done():
			return nil, failed
		case <-time.After(dialRetryPause):
		}
	}
}

// Bridge 把连接接到一对读写端上（ProxyCommand 用 stdin/stdout）。
// 远端关闭时立刻返回：读 in 的那一头关连接叫不醒，等它的话 ssh 会一直挂到超时。
// in 先结束时关掉连接，等远端那个方向收尾。
func Bridge(conn net.Conn, in io.Reader, out io.Writer) error {
	inDone := make(chan error, 1)
	remoteDone := make(chan error, 1)
	go func() {
		_, err := io.Copy(conn, in)
		inDone <- err
	}()
	go func() {
		_, err := io.Copy(out, conn)
		remoteDone <- err
	}()
	var err error
	select {
	case err = <-remoteDone:
		conn.Close()
	case err = <-inDone:
		conn.Close()
		if err2 := <-remoteDone; err == nil {
			err = err2
		}
	}
	if errors.Is(err, net.ErrClosed) {
		err = nil
	}
	return err
}

// ---------------------------------------------------------------- 本机状态端点

// StatusServer 提供 `pac-node up` 的本机状态端点：
//
//	GET /status            本节点和所有对端（不 ping）
//	GET /path?host=H&ping=1  到某个对端的路径和延迟
//	POST /prepare-screen?ip=IP[&route=turn]  只协商设备间的 WebRTC 连接，不开屏幕数据通道
//	POST /prepare-ssh?host=H  只协商已授权云电脑的 WebRTC 连接，不开 SSH 数据通道
func StatusServer(n *Node) http.Handler { return StatusServerWith(n, nil, nil) }

// StatusServerWith 再加两个端点（`up` 用）：
//
//	GET /forward?host=H&port=P[&local=L]  在本机回环端口上开一条到私网对端的转发，返回 {"local":"127.0.0.1:L"}
//	GET /exposed                          正在私网上开放的端口
func StatusServerWith(n *Node, fw *Forwards, ex *Exposer) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /prepare-ssh", func(w http.ResponseWriter, r *http.Request) {
		host, _, _ := net.SplitHostPort(r.RemoteAddr)
		if !net.ParseIP(host).IsLoopback() || r.Header.Get("X-Pac-Prepare-SSH") != "1" || r.Header.Get("Origin") != "" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		n.prepareSSH(r.Context(), r.URL.Query().Get("host"))
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /prepare-screen", func(w http.ResponseWriter, r *http.Request) {
		// A web page cannot issue this loopback request with a form.
		if r.Header.Get("X-Pac-Prepare-Screen") != "1" || r.Header.Get("Origin") != "" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		route := screenRoute(r.URL.Query().Get("route"))
		if route == "" {
			route = screenNormal
		}
		if route != screenNormal && route != screenTURN {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		n.prepareScreen(r.URL.Query().Get("ip"), route)
		w.WriteHeader(http.StatusNoContent)
	})
	if fw != nil {
		mux.HandleFunc("/forward", func(w http.ResponseWriter, r *http.Request) {
			q := r.URL.Query()
			host, port := q.Get("host"), q.Get("port")
			if p, err := strconv.Atoi(port); host == "" || err != nil || p < 1 || p > 65535 {
				http.Error(w, "host and port are required", 400)
				return
			}
			local, _ := strconv.Atoi(q.Get("local"))
			if local < 0 || local > 65535 {
				local = 0
			}
			addr, err := fw.Ensure(r.Context(), net.JoinHostPort(host, port), local)
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			writeJSON(w, map[string]string{"local": addr})
		})
	}
	if ex != nil {
		mux.HandleFunc("/exposed", func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, map[string][]int{"ports": ex.Ports()})
		})
	}
	mux.HandleFunc("/status", func(w http.ResponseWriter, r *http.Request) {
		st, err := n.Status(r.Context())
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		writeJSON(w, st)
	})
	mux.HandleFunc("/path", func(w http.ResponseWriter, r *http.Request) {
		host := r.URL.Query().Get("host")
		if host == "" {
			http.Error(w, "host is required", 400)
			return
		}
		ping, _ := strconv.ParseBool(r.URL.Query().Get("ping"))
		writeJSON(w, n.Path(r.Context(), host, ping))
	})
	return mux
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.Encode(v)
}

// FetchPath 向状态端点查询到 host 的路径。
func FetchPath(ctx context.Context, statusAddr, host string, ping bool) (PeerPath, error) {
	u := fmt.Sprintf("http://%s/path?host=%s&ping=%t", statusAddr, url.QueryEscape(host), ping)
	var pp PeerPath
	err := getJSON(ctx, u, &pp)
	return pp, err
}

// FetchStatus 向状态端点查询本节点概况。
func FetchStatus(ctx context.Context, statusAddr string) (*NodeStatus, error) {
	var st NodeStatus
	err := getJSON(ctx, "http://"+statusAddr+"/status", &st)
	return &st, err
}

func getJSON(ctx context.Context, u string, v any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return err
	}
	// 本机回环，不走系统代理。
	c := &http.Client{Transport: &http.Transport{Proxy: nil}, Timeout: 10 * time.Second}
	resp, err := c.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("%s: %s", resp.Status, b)
	}
	return json.NewDecoder(resp.Body).Decode(v)
}
