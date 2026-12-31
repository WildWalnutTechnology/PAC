// Package clipfiles preserves folder names and empty folders during a clipboard transfer.
// A clipboard archive contains ordinary files and explicit directory entries, stored verbatim.
package clipfiles

import (
	"archive/zip"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MaxRoots     = 100
	maxItems     = 10000
	maxNameBytes = 4 << 20
	maxContents  = 1 << 30
	maxArchive   = maxContents + 16<<20
)

var ErrInvalid = errors.New("unsupported clipboard folder or folder exceeds transfer limits")

// Reject path aliases on both platforms, even when creating an archive on a case-sensitive volume.
func validPath(name string) bool {
	if !fs.ValidPath(name) || name == "." || !utf8.ValidString(name) || len(name) > 4096 || strings.Count(name, "/") > 64 {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if len(part) > 255 || strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") ||
			strings.ContainsAny(part, `\:*?"<>|`) || strings.IndexFunc(part, func(r rune) bool {
			return unicode.IsControl(r) || r >= 0x202a && r <= 0x202e || r >= 0x2066 && r <= 0x2069
		}) >= 0 {
			return false
		}
		stem, _, _ := strings.Cut(strings.ToUpper(part), ".")
		stem = strings.TrimRight(stem, " ")
		switch stem {
		case "CON", "PRN", "NUL", "AUX", "CONIN$", "CONOUT$":
			return false
		}
		if (strings.HasPrefix(stem, "LPT") || strings.HasPrefix(stem, "COM")) && utf8.RuneCountInString(stem) == 4 && strings.ContainsAny(stem[3:], "0123456789¹²³") {
			return false
		}
	}
	return true
}

type budget struct {
	names        map[string]bool
	roots        []string
	bytes, chars int64
}

func (b *budget) add(name string, isDir bool, size int64) error {
	b.bytes += size
	b.chars += int64(len(name))
	key := strings.ToLower(name)
	if size < 0 || size > maxContents || isDir && size != 0 || b.bytes > maxContents || b.chars > maxNameBytes || len(b.names) >= maxItems || !validPath(name) {
		return ErrInvalid
	}
	if _, exists := b.names[key]; exists {
		return ErrInvalid
	}
	if dir := path.Dir(name); dir != "." {
		if !b.names[strings.ToLower(dir)] {
			return ErrInvalid
		}
	} else {
		if len(b.roots) >= MaxRoots {
			return ErrInvalid
		}
		b.roots = append(b.roots, name)
	}
	b.names[key] = isDir
	return nil
}

type cancellable struct {
	ctx context.Context
	io.Reader
}

func (r cancellable) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}

func copyExactly(ctx context.Context, dst io.Writer, src io.ReadCloser, n int64) error {
	defer src.Close()
	got, err := io.Copy(dst, io.LimitReader(cancellable{ctx, src}, n+1))
	if err != nil {
		return err
	}
	if got != n {
		return ErrInvalid
	}
	return nil
}

// Pack takes only the local clipboard's current selection. Never follow a link, read a special
// file, or silently omit part of a folder. Remove unfinished archives on every failure.
func Pack(ctx context.Context, dst string, paths []string) error {
	if len(paths) < 1 || len(paths) > MaxRoots {
		return ErrInvalid
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			out.Close()
			os.Remove(dst)
		}
	}()
	zw := zip.NewWriter(out)
	b := budget{names: make(map[string]bool)}
	for _, p := range paths {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !filepath.IsAbs(p) || filepath.Clean(p) != p || !validPath(filepath.Base(p)) {
			return ErrInvalid
		}
		root, err := os.OpenRoot(filepath.Dir(p))
		if err != nil {
			return err
		}
		err = packItem(ctx, root, filepath.Base(p), "", zw, &b)
		root.Close()
		if err != nil {
			return err
		}
	}
	if err := zw.Close(); err != nil {
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	done = true
	return nil
}

// Walk one directory handle at a time. WalkDir follows a root link, and materialises
// a complete directory before the entry budget can be checked.
func packItem(ctx context.Context, root *os.Root, name, prefix string, zw *zip.Writer, b *budget) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !validPath(name) || strings.Contains(name, "/") {
		return ErrInvalid
	}
	st, err := root.Lstat(name)
	if err != nil || (!st.IsDir() && !st.Mode().IsRegular()) {
		return ErrInvalid
	}
	rel := prefix + name
	archived, size := rel, st.Size()
	if st.IsDir() {
		archived += "/"
		size = 0
	}
	if err = b.add(rel, st.IsDir(), size); err != nil {
		return err
	}
	entry, err := zw.CreateHeader(&zip.FileHeader{Name: archived, Method: zip.Store, Modified: st.ModTime()})
	if err != nil {
		return err
	}
	if !st.IsDir() {
		file, err := root.Open(name)
		if err != nil {
			return err
		}
		actual, err := file.Stat()
		if err != nil || !os.SameFile(actual, st) || !actual.Mode().IsRegular() {
			file.Close()
			return ErrInvalid
		}
		return copyExactly(ctx, entry, file, size)
	}
	child, err := root.OpenRoot(name)
	if err != nil {
		return err
	}
	defer child.Close()
	dir, err := child.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	if actual, err := dir.Stat(); err != nil || !os.SameFile(st, actual) {
		return ErrInvalid
	}
	for {
		entries, err := dir.ReadDir(128)
		for _, item := range entries {
			if err := packItem(ctx, child, item.Name(), archived, zw, b); err != nil {
				return err
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// The sender never uses ZIP64, preambles or comments. Bound central-directory memory before
// archive/zip materialises a potentially large index.
func openArchive(file *os.File) (*zip.Reader, error) {
	st, err := file.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() < 22 || st.Size() > maxArchive {
		return nil, ErrInvalid
	}
	var end [22]byte
	if _, err = file.ReadAt(end[:], st.Size()-22); err != nil {
		return nil, err
	}
	le := binary.LittleEndian
	entries := le.Uint16(end[10:])
	directory := le.Uint32(end[12:])
	if le.Uint32(end[:]) != 0x06054b50 || le.Uint32(end[4:]) != 0 || le.Uint16(end[8:]) != entries || entries == 0 || entries > maxItems ||
		directory > maxNameBytes+maxItems*128 || int64(le.Uint32(end[16:]))+int64(directory) != st.Size()-22 || le.Uint16(end[20:]) != 0 {
		return nil, ErrInvalid
	}
	zr, err := zip.NewReader(file, st.Size())
	if err != nil || len(zr.File) != int(entries) {
		return nil, ErrInvalid
	}
	return zr, nil
}

// Unpack creates dest exclusively and returns its top-level entries in paste order. The caller
// chooses dest, the sender never does. A failure leaves the previous clipboard untouched.
func Unpack(ctx context.Context, archive, dest string) ([]string, error) {
	before, err := os.Lstat(archive)
	if err != nil || !before.Mode().IsRegular() {
		return nil, ErrInvalid
	}
	file, err := os.Open(archive)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	st, err := file.Stat()
	if err != nil || !os.SameFile(before, st) {
		return nil, ErrInvalid
	}
	zr, err := openArchive(file)
	if err != nil {
		return nil, err
	}
	b := budget{names: make(map[string]bool)}
	for _, entry := range zr.File {
		dir := strings.HasSuffix(entry.Name, "/")
		if entry.Method != zip.Store || entry.Flags&1 != 0 || entry.UncompressedSize64 > maxContents || entry.CompressedSize64 != entry.UncompressedSize64 ||
			(!entry.Mode().IsRegular() && !entry.Mode().IsDir()) || dir != entry.Mode().IsDir() {
			return nil, ErrInvalid
		}
		if err = b.add(strings.TrimSuffix(entry.Name, "/"), dir, int64(entry.UncompressedSize64)); err != nil {
			return nil, err
		}
	}
	if err = os.Mkdir(dest, 0700); err != nil {
		return nil, err
	}
	done := false
	defer func() {
		if !done {
			os.RemoveAll(dest)
		}
	}()
	root, err := os.OpenRoot(dest)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	for _, entry := range zr.File {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		local, err := filepath.Localize(strings.TrimSuffix(entry.Name, "/"))
		if err != nil {
			return nil, err
		}
		if entry.FileInfo().IsDir() {
			if err = root.Mkdir(local, 0700); err != nil {
				return nil, err
			}
			continue
		}
		src, err := entry.Open()
		if err != nil {
			return nil, err
		}
		dst, err := root.OpenFile(local, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			src.Close()
			return nil, err
		}
		err = copyExactly(ctx, dst, src, int64(entry.UncompressedSize64))
		closed := dst.Close()
		if err != nil {
			return nil, err
		}
		if closed != nil {
			return nil, closed
		}
	}
	for i, name := range b.roots {
		b.roots[i] = filepath.Join(dest, name)
	}
	done = true
	return b.roots, nil
}
