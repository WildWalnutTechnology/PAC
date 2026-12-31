package caps

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func init() {
	register(Handler{Name: "file.list", Run: fileList})
	register(Handler{Name: "file.read", Run: fileRead})
	register(Handler{Name: "file.write", Run: fileWrite})
}

// FileEntry 是 file.list 的一项。
type FileEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Type    string `json:"type"` // file | dir | symlink | other
	Size    int64  `json:"size"`
	ModTime string `json:"mod_time"`
}

type listArgs struct {
	Path      string `json:"path"`
	Recursive bool   `json:"recursive,omitempty"`
	Hidden    bool   `json:"hidden,omitempty"`
	Max       int    `json:"max,omitempty"`
}

func entryType(m fs.FileMode) string {
	switch {
	case m.IsDir():
		return "dir"
	case m&fs.ModeSymlink != 0:
		return "symlink"
	case m.IsRegular():
		return "file"
	}
	return "other"
}

func fileList(ctx context.Context, c *Call) (*Outcome, error) {
	var a listArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	if a.Path == "" {
		// 没给路径时列出授权目录本身。
		var roots []map[string]string
		for _, r := range c.Grants.Grants.Files.Roots {
			roots = append(roots, map[string]string{"path": r.Path, "mode": r.Mode})
		}
		return &Outcome{Result: map[string]any{"roots": roots}}, nil
	}
	if a.Max <= 0 || a.Max > 10000 {
		a.Max = 1000
	}
	dir, err := c.Grants.ResolvePath(a.Path, false)
	if err != nil {
		return nil, AsError(err, "denied")
	}
	fi, err := os.Stat(dir)
	if err != nil {
		return nil, Errf("not_found", "%v", err)
	}
	if !fi.IsDir() {
		return nil, Errf("not_a_directory", "%s is not a directory", a.Path)
	}
	var out []FileEntry
	truncated := false
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil || p == dir {
			return nil
		}
		if !a.Hidden && strings.HasPrefix(d.Name(), ".") {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if len(out) >= a.Max {
			truncated = true
			return filepath.SkipAll
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		out = append(out, FileEntry{Name: d.Name(), Path: p, Type: entryType(info.Mode()), Size: info.Size(), ModTime: info.ModTime().UTC().Format(time.RFC3339)})
		// WalkDir 不跟随符号链接，所以不会走出授权目录。
		if d.IsDir() && !a.Recursive {
			return filepath.SkipDir
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []FileEntry{}
	}
	return &Outcome{Result: map[string]any{"path": dir, "entries": out, "truncated": truncated}}, nil
}

type readArgs struct {
	Path   string `json:"path"`
	Offset int64  `json:"offset,omitempty"`
}

func fileRead(ctx context.Context, c *Call) (*Outcome, error) {
	var a readArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	p, err := c.Grants.ResolvePath(a.Path, false)
	if err != nil {
		return nil, AsError(err, "denied")
	}
	fi, err := os.Stat(p)
	if err != nil {
		return nil, Errf("not_found", "%v", err)
	}
	if !fi.Mode().IsRegular() {
		return nil, Errf("not_a_file", "%s is not a regular file", a.Path)
	}
	if a.Offset < 0 || a.Offset > fi.Size() {
		return nil, Errf("bad_args", "offset %d out of range (size %d)", a.Offset, fi.Size())
	}
	return &Outcome{
		Result: map[string]any{"path": p, "file_size": fi.Size(), "offset": a.Offset, "mod_time": fi.ModTime().UTC().Format(time.RFC3339)},
		Output: &Output{Path: p, Name: filepath.Base(p), Offset: a.Offset, MIME: mimeOf(p)},
	}, nil
}

func mimeOf(p string) string {
	if t := mime.TypeByExtension(filepath.Ext(p)); t != "" {
		return t
	}
	return "application/octet-stream"
}

type writeArgs struct {
	Path      string `json:"path"`
	StreamID  string `json:"stream_id,omitempty"`
	Size      *int64 `json:"size,omitempty"`
	SHA256    string `json:"sha256,omitempty"`
	Overwrite *bool  `json:"overwrite,omitempty"` // 默认 true
	Mkdirs    *bool  `json:"mkdirs,omitempty"`    // 默认 true：上级目录不存在时创建（仍须在授权目录里）
}

func fileWrite(ctx context.Context, c *Call) (*Outcome, error) {
	var a writeArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	p, err := c.Grants.ResolvePath(a.Path, true)
	if err != nil {
		return nil, AsError(err, "denied")
	}
	if fi, err := os.Lstat(p); err == nil {
		if fi.IsDir() {
			return nil, Errf("is_directory", "%s is a directory", a.Path)
		}
		if a.Overwrite != nil && !*a.Overwrite {
			return nil, Errf("exists", "%s already exists", a.Path)
		}
	}
	dir := filepath.Dir(p)
	if a.Mkdirs == nil || *a.Mkdirs {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, Errf("write_failed", "%v", err)
		}
		// 新建的上级目录可能经过符号链接，再查一次。
		if _, err := c.Grants.ResolvePath(p, true); err != nil {
			return nil, AsError(err, "denied")
		}
	}
	streamID := a.StreamID
	if streamID == "" {
		streamID = c.StreamID(ctx, "in")
	}
	tmp, err := os.CreateTemp(dir, ".pac-write-*")
	if err != nil {
		return nil, Errf("write_failed", "%v", err)
	}
	defer os.Remove(tmp.Name())
	n, sum, err := c.Streams.Download(ctx, streamID, tmp)
	if err != nil {
		tmp.Close()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, AsError(err, "stream_failed")
	}
	if a.Size != nil && *a.Size != n {
		tmp.Close()
		return nil, Errf("size_mismatch", "got %d bytes, want %d", n, *a.Size)
	}
	if a.SHA256 != "" && !strings.EqualFold(a.SHA256, sum) {
		tmp.Close()
		return nil, Errf("sha256_mismatch", "got %s, want %s", sum, a.SHA256)
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return nil, Errf("write_failed", "%v", err)
	}
	tmp.Close()
	if err := os.Rename(tmp.Name(), p); err != nil {
		return nil, Errf("write_failed", "%v", err)
	}
	return &Outcome{Result: map[string]any{"path": p, "size": n, "sha256": sum, "stream_id": streamID}}, nil
}

// HashFile 返回文件从 offset 开始的字节数和 SHA-256。
func HashFile(p string, offset int64) (int64, string, error) {
	f, err := os.Open(p)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return 0, "", err
	}
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil && !errors.Is(err, io.EOF) {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}
