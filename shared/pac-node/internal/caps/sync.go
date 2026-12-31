package caps

import (
	"archive/tar"
	"context"
	"errors"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// pac run 的工作目录同步（2.10 图 2-6）：
//   sync.push：云电脑把项目目录打成 tar，经文件流（云电脑 → 设备）传过来，解到 exec 工作目录下的 dir 里；
//   sync.pull：把 dir 里新出现或改过的文件（相对上次 push 的清单）打成 tar 传回云电脑，云电脑登记成项目文件。
// 都只能在授权的 exec 工作目录里面。

func init() {
	register(Handler{Name: "sync.push", Run: syncPush})
	register(Handler{Name: "sync.pull", Run: syncPull})
}

// ManifestName 是 sync.push 在目标目录里留下的清单（sync.pull 用它判断哪些是产物）。
const ManifestName = ".pac-sync.json"

type manifestEntry struct {
	Size  int64 `json:"size"`
	MTime int64 `json:"mtime"` // UnixNano，解出来以后的本机修改时间
}

type syncArgs struct {
	Dir      string `json:"dir"`                 // 工作目录下的相对路径，例如 .pac-run/myproj
	Clean    bool   `json:"clean,omitempty"`     // push：先清空目录
	MaxBytes int64  `json:"max_bytes,omitempty"` // pull：最多传回多少字节，默认 1 GiB
	Size     int64  `json:"size,omitempty"`
	SHA256   string `json:"sha256,omitempty"`
}

var safeDirRe = regexp.MustCompile(`^[^\x00]+$`)

// syncDir 解析 dir：必须是 exec 工作目录里面的相对路径。
func syncDir(c *Call, dir string, create bool) (string, error) {
	if dir == "" || filepath.IsAbs(dir) || !safeDirRe.MatchString(dir) {
		return "", Errf("bad_args", "dir must be a relative path inside the exec workdir")
	}
	clean := path.Clean(strings.ReplaceAll(dir, `\`, "/"))
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", Errf("bad_args", "dir must be inside the exec workdir")
	}
	wd, err := c.Grants.ResolveWorkdir("")
	if err != nil {
		return "", AsError(err, "denied")
	}
	target := filepath.Join(wd, filepath.FromSlash(clean))
	if create {
		if err := os.MkdirAll(target, 0o755); err != nil {
			return "", err
		}
	}
	if _, err := c.Grants.ResolveWorkdir(target); err != nil {
		return "", AsError(err, "denied")
	}
	return target, nil
}

func syncPush(ctx context.Context, c *Call) (*Outcome, error) {
	var a syncArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	if a.Clean {
		if t, err := syncDir(c, a.Dir, false); err == nil {
			os.RemoveAll(t)
		}
	}
	target, err := syncDir(c, a.Dir, true)
	if err != nil {
		return nil, err
	}
	if c.Streams == nil || c.StreamID == nil {
		return nil, Errf("unsupported", "no data streams")
	}
	sid := c.StreamID(ctx, "in")
	pr, pw := io.Pipe()
	type res struct {
		files int
		bytes int64
		man   map[string]manifestEntry
		err   error
	}
	done := make(chan res, 1)
	go func() {
		files, n, man, err := extractTar(pr, target)
		pr.CloseWithError(err)
		if err != nil {
			io.Copy(io.Discard, pr)
		}
		done <- res{files, n, man, err}
	}()
	n, sum, err := c.Streams.Download(ctx, sid, pw)
	pw.CloseWithError(err)
	r := <-done
	var ae *archiveError
	if errors.As(r.err, &ae) {
		return nil, Errf("bad_archive", "%v", r.err)
	}
	if err != nil {
		return nil, Errf("stream_failed", "%v", err)
	}
	if a.SHA256 != "" && !strings.EqualFold(a.SHA256, sum) {
		return nil, Errf("sha256_mismatch", "got %s", sum)
	}
	b, _ := json.Marshal(r.man)
	if err := os.WriteFile(filepath.Join(target, ManifestName), b, 0o600); err != nil {
		return nil, err
	}
	return &Outcome{Result: map[string]any{"dir": target, "files": r.files, "bytes": r.bytes, "stream_bytes": n, "stream_id": sid}}, nil
}

// archiveError 是压缩包本身有问题（不是传输失败）。
type archiveError struct{ msg string }

func (e *archiveError) Error() string { return e.msg }

// extractTar 把 tar 解到 dir 里：只接受普通文件和目录，路径不能是绝对路径、不能有 ..。
func extractTar(r io.Reader, dir string) (int, int64, map[string]manifestEntry, error) {
	tr := tar.NewReader(r)
	man := map[string]manifestEntry{}
	files := 0
	var total int64
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return files, total, man, nil
		}
		if err != nil {
			if errors.Is(err, tar.ErrHeader) {
				return files, total, man, &archiveError{err.Error()}
			}
			return files, total, man, err
		}
		name := path.Clean(strings.TrimPrefix(strings.ReplaceAll(h.Name, `\`, "/"), "./"))
		if name == "." || name == ManifestName {
			continue
		}
		if path.IsAbs(name) || name == ".." || strings.HasPrefix(name, "../") {
			return files, total, man, &archiveError{fmt.Sprintf("unsafe path %q in archive", h.Name)}
		}
		dst := filepath.Join(dir, filepath.FromSlash(name))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(dst, 0o755); err != nil {
				return files, total, man, err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
				return files, total, man, err
			}
			// 目标是指向别处的链接时先删掉，避免写到目录外面。
			if fi, err := os.Lstat(dst); err == nil && fi.Mode()&fs.ModeSymlink != 0 {
				os.Remove(dst)
			}
			mode := os.FileMode(0o644)
			if h.Mode&0o111 != 0 {
				mode = 0o755
			}
			f, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
			if err != nil {
				return files, total, man, err
			}
			n, err := io.Copy(f, tr)
			f.Close()
			if err != nil {
				return files, total, man, err
			}
			if !h.ModTime.IsZero() {
				os.Chtimes(dst, h.ModTime, h.ModTime)
			}
			fi, _ := os.Stat(dst)
			if fi != nil {
				man[name] = manifestEntry{Size: fi.Size(), MTime: fi.ModTime().UnixNano()}
			}
			files++
			total += n
		default:
			// 链接、设备文件等一律跳过
		}
	}
}

// pullSkip 是 sync.pull 不传回的目录。
var pullSkip = map[string]bool{".git": true, "node_modules": true, "__pycache__": true, ".venv": true}

func syncPull(ctx context.Context, c *Call) (*Outcome, error) {
	var a syncArgs
	if err := decodeArgs(c, &a); err != nil {
		return nil, err
	}
	dir, err := syncDir(c, a.Dir, false)
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(dir); err != nil {
		return nil, Errf("not_found", "%s does not exist (run sync.push first)", a.Dir)
	}
	if a.MaxBytes <= 0 {
		a.MaxBytes = 1 << 30
	}
	man := map[string]manifestEntry{}
	if b, err := os.ReadFile(filepath.Join(dir, ManifestName)); err == nil {
		json.Unmarshal(b, &man)
	}
	type item struct {
		rel string
		fi  fs.FileInfo
	}
	var picked []item
	var total int64
	truncated := false
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || ctx.Err() != nil {
			return ctx.Err()
		}
		rel, _ := filepath.Rel(dir, p)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if rel != "." && pullSkip[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if rel == ManifestName || !d.Type().IsRegular() {
			return nil
		}
		fi, err := d.Info()
		if err != nil {
			return nil
		}
		if m, ok := man[rel]; ok && m.Size == fi.Size() && m.MTime == fi.ModTime().UnixNano() {
			return nil // 是 push 过来的原样文件
		}
		if total+fi.Size() > a.MaxBytes {
			truncated = true
			return nil
		}
		total += fi.Size()
		picked = append(picked, item{rel, fi})
		return nil
	})
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(picked))
	for _, it := range picked {
		names = append(names, it.rel)
	}
	result := map[string]any{"dir": dir, "files": names, "count": len(names), "bytes": total, "truncated": truncated}
	if len(picked) == 0 {
		return &Outcome{Result: result}, nil
	}
	out, err := outputPath(c, ".tar")
	if err != nil {
		return nil, err
	}
	f, err := os.Create(out)
	if err != nil {
		return nil, err
	}
	tw := tar.NewWriter(f)
	for _, it := range picked {
		h, err := tar.FileInfoHeader(it.fi, "")
		if err != nil {
			continue
		}
		h.Name = it.rel
		h.Uname, h.Gname, h.Uid, h.Gid = "", "", 0, 0
		if err := tw.WriteHeader(h); err != nil {
			f.Close()
			return nil, err
		}
		src, err := os.Open(filepath.Join(dir, filepath.FromSlash(it.rel)))
		if err != nil {
			f.Close()
			return nil, err
		}
		_, err = io.CopyN(tw, src, it.fi.Size())
		src.Close()
		if err != nil {
			f.Close()
			return nil, err
		}
	}
	if err := tw.Close(); err != nil {
		f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	return &Outcome{
		Result: result,
		Output: &Output{Path: out, Name: "sync-" + time.Now().Format("20060102-150405") + ".tar", Temp: true, MIME: "application/x-tar"},
	}, nil
}
