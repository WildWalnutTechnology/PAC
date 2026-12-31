package wsrpc

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	defaultReadLines = 400
	maxReadLines     = 2000
	maxFileBytes     = 16 * 1024 * 1024
	defaultSearchMax = 100
	defaultGlobMax   = 500
	syncStateFile    = ".pac-sync-state"
)

var defaultIgnoredDirs = map[string]bool{
	".git":             true,
	"node_modules":     true,
	"dist":             true,
	"build":            true,
	"target":           true,
	".next":            true,
	".nuxt":            true,
	".venv":            true,
	"__pycache__":      true,
	".turbo":           true,
	".cache":           true,
	"DerivedData":      true,
	".cdp-profile":     true,
	".playwright-mcp":  true,
	".browser-profile": true,
}

var defaultIgnoredFiles = map[string]bool{
	".DS_Store": true,
	"Thumbs.db": true,
}

func expandRoot(root string) (string, error) {
	r := strings.TrimSpace(root)
	if r == "" {
		return "", &RPCError{Code: "invalid_argument", Message: "root is required"}
	}
	if r == "~" || strings.HasPrefix(r, "~/") || strings.HasPrefix(r, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", &RPCError{Code: "io_error", Message: err.Error()}
		}
		if r == "~" {
			r = home
		} else {
			r = filepath.Join(home, r[2:])
		}
	}
	abs, err := filepath.Abs(filepath.FromSlash(r))
	if err != nil {
		return "", &RPCError{Code: "invalid_argument", Message: err.Error()}
	}
	return filepath.Clean(abs), nil
}

func resolveSafePath(root, rel string) (string, string, error) {
	absRoot, err := expandRoot(root)
	if err != nil {
		return "", "", err
	}
	cleaned := strings.TrimSpace(rel)
	if cleaned == "" || cleaned == "." {
		return absRoot, ".", nil
	}
	// Normalize incoming slashes so Windows & POSIX callers work seamlessly.
	nativeRel := filepath.FromSlash(strings.ReplaceAll(cleaned, `\`, "/"))
	var target string
	if filepath.IsAbs(nativeRel) {
		target = filepath.Clean(nativeRel)
	} else {
		target = filepath.Clean(filepath.Join(absRoot, nativeRel))
	}
	relOut, err := filepath.Rel(absRoot, target)
	if err != nil {
		return "", "", &RPCError{Code: "path_outside_root", Message: "path cannot be resolved relative to root"}
	}
	if relOut == ".." || strings.HasPrefix(relOut, ".."+string(filepath.Separator)) || filepath.IsAbs(relOut) {
		return "", "", &RPCError{Code: "path_outside_root", Message: fmt.Sprintf("path %q escapes workspace root", rel)}
	}
	return target, filepath.ToSlash(relOut), nil
}

func etagOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:8]) // 16 hex chars
}

// matchGlob implements **-aware glob matching on slash-separated relative paths:
// "**" spans zero or more segments, other segments use path.Match semantics.
// A pattern without "/" matches the basename at any depth.
func matchGlob(pattern, slashPath string) bool {
	if pattern == "" {
		return true
	}
	if !strings.Contains(pattern, "/") {
		ok, err := path.Match(pattern, path.Base(slashPath))
		return err == nil && ok
	}
	return matchGlobSegments(strings.Split(pattern, "/"), strings.Split(slashPath, "/"))
}

func matchGlobSegments(pat, segs []string) bool {
	if len(pat) == 0 {
		return len(segs) == 0
	}
	if pat[0] == "**" {
		for i := 0; i <= len(segs); i++ {
			if matchGlobSegments(pat[1:], segs[i:]) {
				return true
			}
		}
		return false
	}
	if len(segs) == 0 {
		return false
	}
	ok, err := path.Match(pat[0], segs[0])
	if err != nil || !ok {
		return false
	}
	return matchGlobSegments(pat[1:], segs[1:])
}

// truncatePreview cuts s at a rune boundary so multi-byte UTF-8 (e.g. Chinese) is never split.
func truncatePreview(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "…"
}

func detectEOL(data []byte) string {
	if bytes.Contains(data, []byte("\r\n")) {
		return "crlf"
	}
	return "lf"
}

func atomicWriteFile(target string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".pac-ws-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	_ = os.Chmod(tmpName, perm)
	if err := os.Rename(tmpName, target); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func handleRead(p ReadParams) (*ReadResult, error) {
	target, rel, err := resolveSafePath(p.Root, p.Path)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(target)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, &RPCError{Code: "not_found", Message: fmt.Sprintf("file not found: %s", rel)}
		}
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	if info.IsDir() {
		return nil, &RPCError{Code: "is_directory", Message: fmt.Sprintf("path is a directory: %s", rel)}
	}
	if info.Size() > maxFileBytes {
		return nil, &RPCError{Code: "file_too_large", Message: fmt.Sprintf("file exceeds %d bytes", maxFileBytes)}
	}
	raw, err := os.ReadFile(target)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	eol := detectEOL(raw)
	normalized := strings.ReplaceAll(string(raw), "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" && len(raw) > 0 {
		lines = lines[:len(lines)-1]
	}
	total := len(lines)
	start := p.StartLine
	if start < 1 {
		start = 1
	}
	end := p.EndLine
	if end < 1 {
		end = start + defaultReadLines - 1
	}
	if end-start+1 > maxReadLines {
		end = start + maxReadLines - 1
	}
	if start > total && total > 0 {
		start = total + 1
	}
	if end > total {
		end = total
	}
	var sb strings.Builder
	if total > 0 && start <= end {
		for i := start; i <= end; i++ {
			fmt.Fprintf(&sb, "%d: %s\n", i, lines[i-1])
		}
	}
	return &ReadResult{
		Path:       rel,
		Content:    sb.String(),
		StartLine:  start,
		EndLine:    end,
		TotalLines: total,
		Truncated:  end < total,
		Etag:       etagOf(raw),
		EOL:        eol,
		SizeBytes:  info.Size(),
	}, nil
}

func handleReadMany(p ReadManyParams) (*ReadManyResult, error) {
	entries := make([]ReadManyEntry, len(p.Files))
	for i, item := range p.Files {
		res, err := handleRead(ReadParams{
			Root:      p.Root,
			Path:      item.Path,
			StartLine: item.StartLine,
			EndLine:   item.EndLine,
		})
		if err != nil {
			entries[i] = ReadManyEntry{Path: item.Path, Error: err.Error()}
		} else {
			entries[i] = ReadManyEntry{Path: res.Path, File: res}
		}
	}
	return &ReadManyResult{Files: entries}, nil
}

func handleEdit(p EditParams) (*EditResult, error) {
	if len(p.Edits) == 0 {
		return nil, &RPCError{Code: "invalid_argument", Message: "edits must not be empty"}
	}
	target, rel, err := resolveSafePath(p.Root, p.Path)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(target)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, &RPCError{Code: "not_found", Message: fmt.Sprintf("file not found: %s", rel)}
		}
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	raw, err := os.ReadFile(target)
	if err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	currentEtag := etagOf(raw)
	if p.ExpectedEtag != "" && p.ExpectedEtag != currentEtag {
		return nil, &RPCError{
			Code:    "etag_mismatch",
			Message: fmt.Sprintf("file %s changed on device (expected %s, current %s); re-read before editing", rel, p.ExpectedEtag, currentEtag),
		}
	}

	eol := detectEOL(raw)
	content := strings.ReplaceAll(string(raw), "\r\n", "\n")

	for idx, hunk := range p.Edits {
		oldNorm := strings.ReplaceAll(hunk.OldText, "\r\n", "\n")
		newNorm := strings.ReplaceAll(hunk.NewText, "\r\n", "\n")
		if oldNorm == "" {
			return nil, &RPCError{Code: "invalid_argument", Message: fmt.Sprintf("edit[%d].oldText must not be empty", idx)}
		}
		count := strings.Count(content, oldNorm)
		if count == 0 {
			return nil, &RPCError{Code: "edit_not_found", Message: fmt.Sprintf("edit[%d].oldText not found in %s", idx, rel)}
		}
		if count > 1 && hunk.ReplaceAll {
			content = strings.ReplaceAll(content, oldNorm, newNorm)
			continue
		}
		if count > 1 {
			return nil, &RPCError{Code: "edit_ambiguous", Message: fmt.Sprintf("edit[%d].oldText matched %d times in %s; provide more surrounding context", idx, count, rel)}
		}
		content = strings.Replace(content, oldNorm, newNorm, 1)
	}

	var outBytes []byte
	if eol == "crlf" {
		outBytes = []byte(strings.ReplaceAll(content, "\n", "\r\n"))
	} else {
		outBytes = []byte(content)
	}

	if err := atomicWriteFile(target, outBytes, info.Mode().Perm()); err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	return &EditResult{
		Path:         rel,
		Etag:         etagOf(outBytes),
		EOL:          eol,
		AppliedEdits: len(p.Edits),
		SizeBytes:    int64(len(outBytes)),
	}, nil
}

func handleWrite(p WriteParams) (*WriteResult, error) {
	target, rel, err := resolveSafePath(p.Root, p.Path)
	if err != nil {
		return nil, err
	}
	overwrite := true
	if p.Overwrite != nil {
		overwrite = *p.Overwrite
	}
	var perm os.FileMode = 0o644
	if info, statErr := os.Stat(target); statErr == nil {
		if !overwrite {
			return nil, &RPCError{Code: "already_exists", Message: fmt.Sprintf("file already exists: %s", rel)}
		}
		perm = info.Mode().Perm()
	}
	data := []byte(p.Content)
	if err := atomicWriteFile(target, data, perm); err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}
	return &WriteResult{
		Path:      rel,
		Etag:      etagOf(data),
		SizeBytes: int64(len(data)),
	}, nil
}

func handleSearch(p SearchParams) (*SearchResult, error) {
	if strings.TrimSpace(p.Pattern) == "" {
		return nil, &RPCError{Code: "invalid_argument", Message: "pattern is required"}
	}
	absRoot, err := expandRoot(p.Root)
	if err != nil {
		return nil, err
	}
	searchDir := absRoot
	if p.SubPath != "" {
		dir, _, err := resolveSafePath(p.Root, p.SubPath)
		if err != nil {
			return nil, err
		}
		searchDir = dir
	}
	maxRes := p.MaxResults
	if maxRes <= 0 || maxRes > 500 {
		maxRes = defaultSearchMax
	}

	if rgPath, err := exec.LookPath("rg"); err == nil {
		res, rgErr := searchWithRipgrep(rgPath, absRoot, searchDir, p, maxRes)
		if rgErr == nil {
			return res, nil
		}
		// A rejected pattern is a caller error, not a reason to retry with the Go engine.
		var rpcErr *RPCError
		if errors.As(rgErr, &rpcErr) {
			return nil, rpcErr
		}
	}
	return searchWithGo(absRoot, searchDir, p, maxRes)
}

func searchWithRipgrep(rgPath, absRoot, searchDir string, p SearchParams, maxRes int) (*SearchResult, error) {
	args := []string{
		"--json", "--line-number", "--column", "--color", "never",
		"--glob", "!.git/**", "--glob", "!node_modules/**", "--glob", "!dist/**",
		"--glob", "!target/**", "--glob", "!.next/**", "--glob", "!DerivedData/**",
	}
	if p.Literal {
		args = append(args, "-F")
	}
	if p.Glob != "" {
		args = append(args, "--glob", p.Glob)
	}
	args = append(args, "--", p.Pattern, ".")
	cmd := exec.Command(rgPath, args...)
	cmd.Dir = searchDir
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf
	if err := cmd.Start(); err != nil {
		return nil, err
	}

	var matches []SearchMatch
	truncated := false
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		var evt struct {
			Type string `json:"type"`
			Data struct {
				Path       struct{ Text string `json:"text"` } `json:"path"`
				Lines      struct{ Text string `json:"text"` } `json:"lines"`
				LineNumber int                                 `json:"line_number"`
				Submatches []struct{ Start int `json:"start"` } `json:"submatches"`
			} `json:"data"`
		}
		if json.Unmarshal(scanner.Bytes(), &evt) != nil || evt.Type != "match" {
			continue
		}
		if len(matches) >= maxRes {
			truncated = true
			_ = cmd.Process.Kill()
			break
		}
		fullPath := evt.Data.Path.Text
		if !filepath.IsAbs(fullPath) {
			fullPath = filepath.Join(searchDir, fullPath)
		}
		rel, rerr := filepath.Rel(absRoot, fullPath)
		if rerr != nil {
			rel = evt.Data.Path.Text
		}
		col := 1
		if len(evt.Data.Submatches) > 0 {
			col = evt.Data.Submatches[0].Start + 1
		}
		preview := truncatePreview(strings.TrimRight(evt.Data.Lines.Text, "\r\n"), 240)
		matches = append(matches, SearchMatch{
			File:    filepath.ToSlash(rel),
			Line:    evt.Data.LineNumber,
			Column:  col,
			Preview: preview,
		})
	}
	waitErr := cmd.Wait()
	// rg exits 2 on errors like an invalid regex; surface stderr instead of "0 matches".
	// (exit code 1 = no matches; a kill after truncation is our own doing and is ignored.)
	var exitErr *exec.ExitError
	if errors.As(waitErr, &exitErr) && exitErr.ExitCode() == 2 && len(matches) == 0 {
		msg := strings.TrimSpace(stderrBuf.String())
		if len(msg) > 500 {
			msg = msg[:500]
		}
		if msg == "" {
			msg = "ripgrep rejected the pattern"
		}
		return nil, &RPCError{Code: "invalid_pattern", Message: msg}
	}
	return &SearchResult{Matches: matches, Truncated: truncated, Engine: "rg"}, nil
}

func searchWithGo(absRoot, searchDir string, p SearchParams, maxRes int) (*SearchResult, error) {
	var re *regexp.Regexp
	if !p.Literal {
		var err error
		re, err = regexp.Compile(p.Pattern)
		if err != nil {
			return nil, &RPCError{Code: "invalid_pattern", Message: err.Error()}
		}
	}
	var matches []SearchMatch
	truncated := false
	errStop := fmt.Errorf("stop")

	_ = filepath.WalkDir(searchDir, func(fp string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if fp != searchDir && defaultIgnoredDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if p.Glob != "" {
			rel, _ := filepath.Rel(absRoot, fp)
			if !matchGlob(p.Glob, filepath.ToSlash(rel)) {
				return nil
			}
		}
		info, ierr := d.Info()
		if ierr != nil || info.Size() > 2*1024*1024 {
			return nil
		}
		data, rerr := os.ReadFile(fp)
		if rerr != nil || bytes.IndexByte(data, 0) >= 0 {
			return nil // skip binary files
		}
		rel, _ := filepath.Rel(absRoot, fp)
		slashRel := filepath.ToSlash(rel)
		scanner := bufio.NewScanner(bytes.NewReader(data))
		scanner.Buffer(make([]byte, 32*1024), 1024*1024)
		lineNo := 0
		for scanner.Scan() {
			lineNo++
			text := scanner.Text()
			col := -1
			if p.Literal {
				if idx := strings.Index(text, p.Pattern); idx >= 0 {
					col = idx + 1
				}
			} else if loc := re.FindStringIndex(text); loc != nil {
				col = loc[0] + 1
			}
			if col > 0 {
				if len(matches) >= maxRes {
					truncated = true
					return errStop
				}
				preview := truncatePreview(text, 240)
				matches = append(matches, SearchMatch{
					File:    slashRel,
					Line:    lineNo,
					Column:  col,
					Preview: preview,
				})
			}
		}
		return nil
	})
	return &SearchResult{Matches: matches, Truncated: truncated, Engine: "go"}, nil
}

func handleGlob(p GlobParams) (*GlobResult, error) {
	absRoot, err := expandRoot(p.Root)
	if err != nil {
		return nil, err
	}
	baseDir := absRoot
	if p.SubPath != "" {
		d, _, err := resolveSafePath(p.Root, p.SubPath)
		if err != nil {
			return nil, err
		}
		baseDir = d
	}
	limit := p.Limit
	if limit <= 0 || limit > 2000 {
		limit = defaultGlobMax
	}
	_, gitErr := os.Stat(filepath.Join(absRoot, ".git"))
	isGitRepo := gitErr == nil
	byMtime := p.SortBy == "mtime"
	const maxMtimeScan = 20000

	var files []string
	var entries []GlobFileEntry
	truncated := false
	errStop := fmt.Errorf("stop")

	_ = filepath.WalkDir(baseDir, func(fp string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, rerr := filepath.Rel(absRoot, fp)
		if rerr != nil || rel == "." {
			return nil
		}
		slash := filepath.ToSlash(rel)
		depth := strings.Count(slash, "/") + 1
		if d.IsDir() {
			if defaultIgnoredDirs[d.Name()] {
				return filepath.SkipDir
			}
			if p.MaxDepth > 0 && depth >= p.MaxDepth {
				return filepath.SkipDir
			}
			return nil
		}
		if defaultIgnoredFiles[d.Name()] {
			return nil
		}
		if p.MaxDepth > 0 && depth > p.MaxDepth {
			return nil
		}
		if p.Pattern != "" && !matchGlob(p.Pattern, slash) {
			return nil
		}
		if byMtime {
			if len(entries) >= maxMtimeScan {
				truncated = true
				return errStop
			}
			info, ierr := d.Info()
			if ierr != nil {
				return nil
			}
			entries = append(entries, GlobFileEntry{
				Path:      slash,
				MtimeMs:   info.ModTime().UnixMilli(),
				SizeBytes: info.Size(),
			})
			return nil
		}
		if len(files) >= limit {
			truncated = true
			return errStop
		}
		files = append(files, slash)
		return nil
	})
	if byMtime {
		sort.Slice(entries, func(i, j int) bool {
			if entries[i].MtimeMs != entries[j].MtimeMs {
				return entries[i].MtimeMs > entries[j].MtimeMs
			}
			return entries[i].Path < entries[j].Path
		})
		if len(entries) > limit {
			truncated = true
			entries = entries[:limit]
		}
		files = make([]string, len(entries))
		for i, e := range entries {
			files[i] = e.Path
		}
		return &GlobResult{
			Files:     files,
			Entries:   entries,
			IsGitRepo: &isGitRepo,
			Truncated: truncated,
		}, nil
	}
	sort.Strings(files)
	return &GlobResult{Files: files, IsGitRepo: &isGitRepo, Truncated: truncated}, nil
}

type syncStatePayload struct {
	EpochID   string `json:"epochId"`
	UpdatedAt string `json:"updatedAt"`
}

func handleSyncState(p SyncStateParams) (*SyncStateResult, error) {
	absRoot, err := expandRoot(p.Root)
	if err != nil {
		return nil, err
	}
	res := &SyncStateResult{
		Root:         absRoot,
		PlatformRoot: absRoot,
	}
	if _, statErr := os.Stat(absRoot); statErr == nil {
		res.Exists = true
		if data, rerr := os.ReadFile(filepath.Join(absRoot, syncStateFile)); rerr == nil {
			var st syncStatePayload
			if json.Unmarshal(data, &st) == nil {
				res.EpochID = st.EpochID
			}
		}
		return res, nil
	}

	// Optional fast copy-on-write clone from base checkout slot (e.g. APFS cp -c / Linux reflink).
	if p.CloneFrom != "" {
		src, serr := expandRoot(p.CloneFrom)
		if serr == nil {
			if _, stErr := os.Stat(src); stErr == nil {
				if mkErr := os.MkdirAll(filepath.Dir(absRoot), 0o755); mkErr == nil {
					var cmd *exec.Cmd
					if runtime.GOOS == "darwin" {
						cmd = exec.Command("cp", "-c", "-R", src, absRoot)
					} else if runtime.GOOS == "linux" {
						cmd = exec.Command("cp", "--reflink=auto", "-a", src, absRoot)
					}
					if cmd != nil && cmd.Run() == nil {
						res.Exists = true
						res.ClonedFrom = src
						if data, rerr := os.ReadFile(filepath.Join(absRoot, syncStateFile)); rerr == nil {
							var st syncStatePayload
							if json.Unmarshal(data, &st) == nil {
								res.EpochID = st.EpochID
							}
						}
					}
				}
			}
		}
	}
	return res, nil
}

func handleSyncApply(p SyncApplyParams) (*SyncApplyResult, error) {
	t0 := time.Now()
	absRoot, err := expandRoot(p.Root)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(absRoot, 0o755); err != nil {
		return nil, &RPCError{Code: "io_error", Message: err.Error()}
	}

	extracted := 0
	if p.TarGzBase64 != "" {
		rawTarGz, err := base64.StdEncoding.DecodeString(p.TarGzBase64)
		if err != nil {
			return nil, &RPCError{Code: "invalid_argument", Message: "invalid base64 tarGzBase64: " + err.Error()}
		}
		gz, err := gzip.NewReader(bytes.NewReader(rawTarGz))
		if err != nil {
			return nil, &RPCError{Code: "invalid_argument", Message: "invalid gzip stream: " + err.Error()}
		}
		defer gz.Close()
		tr := tar.NewReader(gz)
		for {
			hdr, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				return nil, &RPCError{Code: "io_error", Message: "tar read error: " + err.Error()}
			}
			cleanName := strings.TrimPrefix(hdr.Name, "./")
			if cleanName == "" || cleanName == "." {
				continue
			}
			target, _, perr := resolveSafePath(absRoot, cleanName)
			if perr != nil {
				return nil, perr
			}
			switch hdr.Typeflag {
			case tar.TypeDir:
				if err := os.MkdirAll(target, 0o755); err != nil {
					return nil, &RPCError{Code: "io_error", Message: err.Error()}
				}
			case tar.TypeReg, tar.TypeRegA:
				data, rerr := io.ReadAll(tr)
				if rerr != nil {
					return nil, &RPCError{Code: "io_error", Message: rerr.Error()}
				}
				mode := os.FileMode(hdr.Mode) & 0o777
				if mode == 0 {
					mode = 0o644
				}
				if err := atomicWriteFile(target, data, mode); err != nil {
					return nil, &RPCError{Code: "io_error", Message: err.Error()}
				}
				extracted++
			}
		}
	}

	deleted := 0
	for _, delRel := range p.DeletedPaths {
		if strings.TrimSpace(delRel) == "" {
			continue
		}
		target, _, perr := resolveSafePath(absRoot, delRel)
		if perr != nil {
			continue
		}
		if err := os.Remove(target); err == nil {
			deleted++
		}
	}

	if p.EpochID != "" {
		stateBytes, _ := json.Marshal(syncStatePayload{
			EpochID:   p.EpochID,
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		})
		_ = atomicWriteFile(filepath.Join(absRoot, syncStateFile), stateBytes, 0o644)
	}

	return &SyncApplyResult{
		Root:         absRoot,
		EpochID:      p.EpochID,
		Extracted:    extracted,
		Deleted:      deleted,
		DurationMs:   time.Since(t0).Milliseconds(),
		PlatformRoot: absRoot,
	}, nil
}
