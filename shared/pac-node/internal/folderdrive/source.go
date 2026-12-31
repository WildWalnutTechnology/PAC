// Package folderdrive maps a folder that the controller explicitly selected as a read-only
// drive on the controlled desktop. Only opaque, session-local numbers cross the screen link.
package folderdrive

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"mime"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	Page        = 32
	Block       = 32 << 10
	MaxNodes    = 50000
	MaxChildren = 8192
	MaxFile     = 8 << 40
	MaxDepth    = 64
)

var ErrDenied = errors.New("folder unavailable")

type Query struct {
	Op     string `json:"op"`
	Node   int    `json:"node"`
	Offset int64  `json:"offset"`
	Length int    `json:"length"`
}

func (q Query) Valid() bool {
	if q.Node < 0 || q.Node > MaxNodes || q.Offset < 0 {
		return false
	}
	switch q.Op {
	case "list":
		return q.Length == 0 && q.Offset <= MaxChildren && q.Offset%Page == 0
	case "read":
		return q.Node != 0 && q.Length > 0 && q.Length <= Block && q.Offset <= MaxFile-int64(q.Length)
	}
	return false
}

type Entry struct {
	ID        int    `json:"id"`
	Label     string `json:"name"`
	Directory bool   `json:"directory,omitempty"`
	Bytes     int64  `json:"size,omitempty"`
	Modified  int64  `json:"modified"`
}

func (e Entry) Name() string { return e.Label }
func (e Entry) Size() int64  { return e.Bytes }
func (e Entry) Mode() os.FileMode {
	if e.Directory {
		return os.ModeDir | 0500
	}
	return 0400
}
func (e Entry) ModTime() time.Time { return time.UnixMilli(e.Modified) }
func (e Entry) IsDir() bool        { return e.Directory }
func (e Entry) Sys() any           { return nil }
func (e Entry) ContentType(context.Context) (string, error) {
	if ct := mime.TypeByExtension(path.Ext(e.Label)); ct != "" {
		return ct, nil
	}
	return "application/octet-stream", nil
}

func validName(name string) bool {
	return len(name) <= 255 && utf8.ValidString(name) && fs.ValidPath(name) && name != "." &&
		!strings.ContainsAny(name, "/\\:*?\"<>|") && !strings.HasSuffix(name, ".") && !strings.HasSuffix(name, " ") &&
		strings.IndexFunc(name, func(c rune) bool {
			return unicode.IsControl(c) || c >= 0x202a && c <= 0x202e || c >= 0x2066 && c <= 0x2069
		}) < 0
}

type localNode struct {
	Entry
	parent   int
	identity os.FileInfo
	children []Entry
}

// Source owns one pinned root. Neither the renderer nor the device supplies a path
// after the native file chooser returns. Replaced entries receive fresh numbers.
type Source struct {
	mu    sync.Mutex
	root  *os.Root
	nodes []localNode
}

func Open(directory string) (*Source, error) {
	if !filepath.IsAbs(directory) {
		return nil, ErrDenied
	}
	before, err := os.Lstat(directory)
	if err != nil || !before.IsDir() || isRedirect(before) {
		return nil, ErrDenied
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, ErrDenied
	}
	actual, err := root.Stat(".")
	if err != nil || !os.SameFile(actual, before) {
		root.Close()
		return nil, ErrDenied
	}
	return &Source{root: root, nodes: []localNode{{Entry: Entry{Directory: true, Label: "PAC"}, identity: actual}}}, nil
}

func (s *Source) Close() error { return s.root.Close() }

// Reopen every component relative to the original root and verify its identity.
// No followed link or renamed parent can substitute a different file for an issued ID.
func (s *Source) open(id int) (*os.File, error) {
	var chain []int
	for next := id; next != 0; next = s.nodes[next].parent {
		if len(chain) >= MaxDepth {
			return nil, ErrDenied
		}
		chain = append(chain, next)
	}
	root := s.root
	defer func() {
		if root != s.root {
			root.Close()
		}
	}()
	if id == 0 {
		return root.Open(".")
	}
	for i := len(chain) - 1; i >= 0; i-- {
		item := s.nodes[chain[i]]
		st, err := root.Lstat(item.Label)
		if err != nil || isRedirect(st) || !os.SameFile(item.identity, st) || st.IsDir() != item.Directory || (!st.IsDir() && !st.Mode().IsRegular()) {
			return nil, ErrDenied
		}
		if i == 0 {
			file, err := root.Open(item.Label)
			if err != nil {
				return nil, ErrDenied
			}
			info, err := file.Stat()
			if err != nil || !os.SameFile(info, st) || (!info.IsDir() && (info.Size() != item.Bytes || info.ModTime().UnixMilli() != item.Modified)) {
				file.Close()
				return nil, ErrDenied
			}
			return file, nil
		}
		sub, err := root.OpenRoot(item.Label)
		if err != nil {
			return nil, ErrDenied
		}
		if root != s.root {
			root.Close()
		}
		root = sub
		inside, err := root.Stat(".")
		if err != nil || !os.SameFile(st, inside) {
			return nil, ErrDenied
		}
	}
	return nil, ErrDenied
}

func (s *Source) list(ctx context.Context, id int) error {
	dir, err := s.open(id)
	if err != nil {
		return err
	}
	defer dir.Close()
	previous := make(map[string]int)
	for _, child := range s.nodes[id].children {
		previous[child.Label] = child.ID
	}
	children := make([]Entry, 0)
	seen := make(map[string]bool)
	scanned := 0
	for {
		items, err := dir.ReadDir(128)
		scanned += len(items)
		if scanned > MaxChildren {
			return ErrDenied
		}
		for _, item := range items {
			if err := ctx.Err(); err != nil {
				return err
			}
			label := item.Name()
			key := strings.ToLower(label)
			if !validName(label) || seen[key] || item.Type()&os.ModeSymlink != 0 {
				continue
			}
			info, err := item.Info()
			if err != nil || isRedirect(info) || (!info.IsDir() && !info.Mode().IsRegular()) || info.Size() < 0 || info.Size() > MaxFile {
				continue
			}
			// On some Windows volumes Go defers loading the file ID until the first SameFile call.
			// Pin it now, while issuing the node, instead of at the next remote open.
			if !os.SameFile(info, info) {
				continue
			}
			seen[key] = true
			node := previous[label]
			if node == 0 || !os.SameFile(s.nodes[node].identity, info) {
				node = len(s.nodes)
				if node > MaxNodes {
					return ErrDenied
				}
				s.nodes = append(s.nodes, localNode{parent: id, identity: info})
			}
			entry := Entry{ID: node, Label: label, Directory: info.IsDir(), Modified: info.ModTime().UnixMilli()}
			if !entry.Directory {
				entry.Bytes = info.Size()
			}
			s.nodes[node].Entry = entry
			children = append(children, entry)
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return ErrDenied
		}
	}
	s.nodes[id].children = children
	return nil
}

func (s *Source) Respond(ctx context.Context, q Query) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !q.Valid() || q.Node >= len(s.nodes) || ctx.Err() != nil {
		return nil, ErrDenied
	}
	n := s.nodes[q.Node]
	if q.Op == "list" && n.Directory {
		if q.Offset == 0 {
			if err := s.list(ctx, q.Node); err != nil {
				return nil, ErrDenied
			}
			n = s.nodes[q.Node]
		}
		if n.children == nil || q.Offset > int64(len(n.children)) {
			return nil, ErrDenied
		}
		// HTML escaping would expand a legal 255-byte name containing & beyond the page budget.
		var data bytes.Buffer
		encoder := json.NewEncoder(&data)
		encoder.SetEscapeHTML(false)
		err := encoder.Encode(n.children[q.Offset:min(int(q.Offset)+Page, len(n.children))])
		if err != nil || data.Len() > Block {
			return nil, ErrDenied
		}
		return data.Bytes(), nil
	}
	if q.Op != "read" || n.Directory || q.Offset+int64(q.Length) > n.Bytes {
		return nil, ErrDenied
	}
	f, err := s.open(q.Node)
	if err != nil {
		return nil, ErrDenied
	}
	defer f.Close()
	data := make([]byte, q.Length)
	if _, err = f.ReadAt(data, q.Offset); err != nil || ctx.Err() != nil {
		return nil, ErrDenied
	}
	return data, nil
}
