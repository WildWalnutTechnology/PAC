package folderdrive

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/webdav"
)

// Exchange sends a numbered read or directory page through the live, authenticated
// control session. Failure must never fall back to reading this computer's own files.
type Exchange func(context.Context, Query) ([]byte, error)
type listing struct {
	at     time.Time
	items  []os.FileInfo
	byName map[string]Entry
}

type volume struct {
	query Exchange
	root  Entry
	mu    sync.Mutex
	cache map[int]*listing
}

func newVolume(query Exchange) *volume {
	return &volume{query: query, root: Entry{Label: "PAC", Directory: true, Modified: time.Now().UnixMilli()}, cache: make(map[int]*listing)}
}

func (v *volume) list(ctx context.Context, id int) (*listing, error) {
	// A PROPFIND also opens every individual entry for properties. Share one
	// directory snapshot between those calls, without retaining old listings.
	v.mu.Lock()
	defer v.mu.Unlock()
	if cached, ok := v.cache[id]; ok && time.Since(cached.at) < 3*time.Second {
		return cached, nil
	}
	items := []os.FileInfo{}
	byName := make(map[string]Entry)
	for {
		data, err := v.query(ctx, Query{Op: "list", Node: id, Offset: int64(len(items))})
		if err != nil {
			return nil, os.ErrPermission
		}
		var page []Entry
		if len(data) > Block || json.Unmarshal(data, &page) != nil || page == nil || len(page) > Page || len(items)+len(page) > MaxChildren {
			return nil, os.ErrPermission
		}
		for _, item := range page {
			key := strings.ToLower(item.Label)
			if !validName(item.Label) || byName[key].ID != 0 || item.ID < 1 || item.ID > MaxNodes || item.ID == id ||
				item.Bytes < 0 || item.Bytes > MaxFile || item.Directory && item.Bytes != 0 ||
				item.Modified < -62135596800000 || item.Modified > 253402300799999 {
				return nil, os.ErrPermission
			}
			byName[key] = item
			items = append(items, item)
		}
		if len(page) < Page {
			break
		}
	}
	if len(v.cache) >= 64 {
		clear(v.cache)
	}
	v.cache[id] = &listing{time.Now(), items, byName}
	return v.cache[id], nil
}

func (v *volume) Stat(ctx context.Context, name string) (os.FileInfo, error) {
	if ctx.Err() != nil {
		return nil, os.ErrPermission
	}
	rel := strings.TrimSuffix(strings.TrimPrefix(name, "/"), "/")
	if rel == "" {
		return v.root, nil
	}
	if len(rel) > 4096 || strings.Count(rel, "/") >= MaxDepth || !fs.ValidPath(rel) {
		return nil, os.ErrNotExist
	}
	node := v.root
	for _, part := range strings.Split(rel, "/") {
		if !node.Directory || !validName(part) {
			return nil, os.ErrNotExist
		}
		entries, err := v.list(ctx, node.ID)
		if err != nil {
			return nil, err
		}
		var found bool
		node, found = entries.byName[strings.ToLower(part)]
		if !found || node.Label != part {
			return nil, os.ErrNotExist
		}
	}
	return node, nil
}

func (v *volume) OpenFile(ctx context.Context, name string, flags int, _ os.FileMode) (webdav.File, error) {
	if flags != os.O_RDONLY {
		return nil, os.ErrPermission
	}
	info, err := v.Stat(ctx, name)
	if err != nil {
		return nil, err
	}
	return &remoteFile{ctx: ctx, v: v, entry: info.(Entry)}, nil
}
func (*volume) Mkdir(context.Context, string, os.FileMode) error { return os.ErrPermission }
func (*volume) RemoveAll(context.Context, string) error          { return os.ErrPermission }
func (*volume) Rename(context.Context, string, string) error     { return os.ErrPermission }

type remoteFile struct {
	ctx    context.Context
	v      *volume
	entry  Entry
	offset int64
	items  []os.FileInfo
}

func (f *remoteFile) Close() error               { return nil }
func (f *remoteFile) Stat() (os.FileInfo, error) { return f.entry, nil }
func (f *remoteFile) Write([]byte) (int, error)  { return 0, os.ErrPermission }
func (f *remoteFile) Readdir(count int) ([]os.FileInfo, error) {
	if !f.entry.Directory {
		return nil, os.ErrInvalid
	}
	if f.items == nil {
		items, err := f.v.list(f.ctx, f.entry.ID)
		if err != nil {
			return nil, err
		}
		f.items = items.items
	}
	if count > 0 && len(f.items) == 0 {
		return nil, io.EOF
	}
	if count <= 0 || count > len(f.items) {
		count = len(f.items)
	}
	items := f.items[:count]
	f.items = f.items[count:]
	return items, nil
}
func (f *remoteFile) Seek(offset int64, whence int) (int64, error) {
	if f.entry.Directory {
		return 0, os.ErrInvalid
	}
	switch whence {
	case io.SeekStart:
	case io.SeekCurrent:
		offset += f.offset
	case io.SeekEnd:
		offset += f.entry.Bytes
	default:
		return 0, os.ErrInvalid
	}
	if offset < 0 || offset > f.entry.Bytes {
		return 0, os.ErrInvalid
	}
	f.offset = offset
	return offset, nil
}
func (f *remoteFile) Read(p []byte) (int, error) {
	if f.entry.Directory {
		return 0, os.ErrInvalid
	}
	if len(p) == 0 {
		return 0, nil
	}
	size := int(min(int64(len(p)), Block, f.entry.Bytes-f.offset))
	if size <= 0 {
		return 0, io.EOF
	}
	data, err := f.v.query(f.ctx, Query{Op: "read", Node: f.entry.ID, Offset: f.offset, Length: size})
	if err != nil || len(data) != size {
		return 0, io.ErrUnexpectedEOF
	}
	copy(p, data)
	f.offset += int64(size)
	return size, nil
}

// The native clients can probe OPTIONS at the origin, but all metadata and bytes
// require the exact per-mount capability. Never serve HTML or executable MIME types.
func safePath(name string) bool {
	return name == "" || name == "/" || (strings.HasPrefix(name, "/") && path.Clean(name) == strings.TrimSuffix(name, "/") && !strings.ContainsAny(name, "\\\x00"))
}
