package folderdrive

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"strings"
	"time"

	"golang.org/x/net/webdav"
)

type Mount func(ctx context.Context, endpoint string) (label string, unmount func(), err error)

func handler(host, prefix string, query Exchange) http.Handler {
	dav := webdav.Handler{Prefix: prefix, FileSystem: newVolume(query), LockSystem: webdav.NewMemLS()}
	limit := make(chan struct{}, 8)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		const allowed = "OPTIONS, PROPFIND, GET, HEAD"
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
		if r.Host != host || r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" || r.URL.RawQuery != "" {
			http.NotFound(w, r)
			return
		}
		if r.Method == "OPTIONS" {
			w.Header().Set("Allow", allowed)
			w.Header().Set("DAV", "1")
			w.Header().Set("MS-Author-Via", "DAV")
			w.WriteHeader(http.StatusOK)
			return
		}
		tail, ok := strings.CutPrefix(r.URL.Path, prefix)
		if !ok || !safePath(tail) {
			http.NotFound(w, r)
			return
		}
		switch r.Method {
		case "GET", "HEAD":
			w.Header().Set("Content-Type", "application/octet-stream")
			if strings.Contains(r.Header.Get("Range"), ",") {
				w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
				return
			}
		case "PROPFIND":
			switch r.Header.Get("Depth") {
			case "0", "1":
			case "":
				r.Header.Set("Depth", "1")
			default:
				w.WriteHeader(http.StatusForbidden)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
		default:
			w.Header().Set("Allow", allowed)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		select {
		case limit <- struct{}{}:
			defer func() { <-limit }()
		default:
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		dav.ServeHTTP(w, r)
	})
}

// Run serves only loopback for the lifetime of the grant. The random URL never
// leaves this computer, enters logs, or appears in a protocol message.
func Run(ctx context.Context, mount Mount, query Exchange, ready func(string)) error {
	if mount == nil || query == nil || ctx.Err() != nil {
		return ErrDenied
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return ErrDenied
	}
	defer listener.Close()
	host := listener.Addr().String()
	var nonce [24]byte
	rand.Read(nonce[:])
	prefix := "/pac-" + hex.EncodeToString(nonce[:])
	server := http.Server{
		Handler: handler(host, prefix, query), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		IdleTimeout: 15 * time.Second, MaxHeaderBytes: 16 << 10, BaseContext: func(net.Listener) context.Context { return ctx },
	}
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(listener) }()
	defer server.Close()
	stop := context.AfterFunc(ctx, func() { server.Close() })
	defer stop()
	attempt, cancel := context.WithTimeout(ctx, 25*time.Second)
	label, unmount, err := mount(attempt, "http://"+host+prefix+"/")
	cancel()
	if err != nil || unmount == nil {
		return ErrDenied
	}
	defer func() {
		// Revoke the endpoint before asking the system to remove the drive.
		// A busy native filesystem can block in the kernel during disconnection.
		server.Close()
		finishUnmount(unmount, 2*time.Second)
	}()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	ready(label)
	select {
	case <-ctx.Done():
		return ctx.Err()
	case err := <-stopped:
		if errors.Is(err, http.ErrServerClosed) {
			return ctx.Err()
		}
		return ErrDenied
	}
}

func finishUnmount(unmount func(), timeout time.Duration) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		unmount()
	}()
	select {
	case <-done:
	case <-time.After(timeout):
	}
}
