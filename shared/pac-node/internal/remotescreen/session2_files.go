package remotescreen

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/clipfiles"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// 文件剪贴板：内容走已有的文件传输，这里只交换路径。
// 控制端粘贴时把文件传进会话目录下的编号子目录，再用 clipboard_files 让本机把它们放进剪贴板；
// 本机复制文件时把路径告诉控制端，由控制端决定要不要取。

const (
	maxClipboardFiles = clipfiles.MaxRoots
	// maxClipboardPaths 让 clipboard_files 消息装得进一个控制帧。
	maxClipboardPaths = 40 << 10
	// clipboardFilesKept：会话结束时可能还在粘贴，暂存的文件留一天，由之后的会话清理。
	clipboardFilesKept = 24 * time.Hour
)

type clipboardFiles struct {
	dir string // 本次会话的暂存目录；空值是不提供
	on  bool   // 控制端能收文件，要求本机告诉它
	// 控制端第 n 次粘贴用编号 n 的子目录，同名文件不会互相改名。只有读输入的协程用。
	batch              int
	folders            bool
	offer              uint32
	count              int64
	offered            []string
	packing, unpacking context.CancelFunc
}

func (s *session2) fileClipboard() screen.FileClipboard {
	c, _ := s.sys.Clipboard.(screen.FileClipboard)
	return c
}

// openFiles 在 mu 下建好本次会话的暂存目录。
func (s *session2) openFiles() bool {
	if s.fileClipboard() == nil || s.sys.ClipboardDir == "" {
		return false
	}
	base := s.sys.ClipboardDir
	if err := os.MkdirAll(base, 0o700); err != nil {
		return false
	}
	old, _ := os.ReadDir(base)
	for _, e := range old {
		if info, err := e.Info(); err == nil && e.IsDir() && strings.HasPrefix(e.Name(), "paste-") && time.Since(info.ModTime()) > clipboardFilesKept {
			_ = os.RemoveAll(filepath.Join(base, e.Name()))
		}
	}
	dir, err := os.MkdirTemp(base, "paste-")
	if err != nil {
		return false
	}
	// 下一批的目录要在控制端开始上传之前就有，所以总是多备一个。
	for n := 1; n <= 2; n++ {
		if err := os.Mkdir(filepath.Join(dir, strconv.Itoa(n)), 0o700); err != nil {
			return false
		}
	}
	s.files.dir = dir
	return true
}

func (f *clipboardFiles) revoke() {
	f.offered = nil
	if f.packing != nil {
		f.packing()
	}
	if f.unpacking != nil {
		f.unpacking()
	}
}

func (s *session2) fileResult(batch uint32, ok bool) {
	if batch != 0 {
		s.send(map[string]any{"type": "clipboard_files_ack", "batch": batch, "ok": ok})
	} else if !ok && s.clipActive() {
		s.send(map[string]any{"type": "clipboard_state", "enabled": true, "reason": "files_failed"})
	}
}

// 新版双方按批号确认。旧端仍用原来的同步路径，保证后面的粘贴键不会抢先执行。
func (s *session2) receiveFiles(m control2) {
	s.mu.Lock()
	if s.files.dir == "" || s.stopped || !s.canControl || (m.Batch != 0 && int(m.Batch) != s.files.batch+1) {
		s.fileResult(m.Batch, false)
		s.mu.Unlock()
		return
	}
	s.files.batch++
	batch := filepath.Join(s.files.dir, strconv.Itoa(s.files.batch))
	_ = os.Mkdir(filepath.Join(s.files.dir, strconv.Itoa(s.files.batch+2)), 0700)
	epoch := s.clipEpoch
	enabled := s.files.folders && s.files.on && m.Batch != 0
	if !s.clipActive() || s.files.unpacking != nil || (m.Archive && (!enabled || len(m.Paths) != 1)) {
		s.fileResult(m.Batch, false)
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	paths, err := batchPaths(batch, m.Paths)
	if err == nil && m.Archive {
		ctx, cancel := context.WithTimeout(s.ctx, 2*time.Minute)
		s.mu.Lock()
		s.files.unpacking = cancel
		s.mu.Unlock()
		go func() {
			defer cancel()
			dest := filepath.Join(batch, "unpacked")
			roots, err := clipfiles.Unpack(ctx, paths[0], dest)
			if err == nil {
				_ = os.Remove(paths[0])
				err = s.writeFiles(roots, epoch, true)
				if err != nil {
					_ = os.RemoveAll(dest)
				}
			}
			s.mu.Lock()
			s.files.unpacking = nil
			s.fileResult(m.Batch, err == nil)
			s.mu.Unlock()
		}()
		return
	}
	if err == nil {
		err = s.writeFiles(paths, epoch, false)
	}
	s.mu.Lock()
	s.fileResult(m.Batch, err == nil)
	s.mu.Unlock()
}

func batchPaths(batch string, paths []string) ([]string, error) {
	if len(paths) == 0 || len(paths) > maxClipboardFiles {
		return nil, clipfiles.ErrInvalid
	}
	// SFTP 可能给盘符加一个前导斜杠。拒绝替换成链接的批次目录和文件。
	for _, p := range []string{filepath.Dir(batch), batch} {
		st, err := os.Lstat(p)
		if err != nil || !st.IsDir() {
			return nil, clipfiles.ErrInvalid
		}
	}
	clean := make([]string, len(paths))
	for i, p := range paths {
		if runtime.GOOS == "windows" && strings.HasPrefix(p, "/") && filepath.VolumeName(p[1:]) != "" {
			p = p[1:]
		}
		clean[i] = filepath.Clean(p)
		if filepath.Dir(clean[i]) != batch {
			return nil, clipfiles.ErrInvalid
		}
		st, err := os.Lstat(clean[i])
		if err != nil || !st.Mode().IsRegular() {
			return nil, clipfiles.ErrInvalid
		}
	}
	return clean, nil
}

func (s *session2) writeFiles(paths []string, epoch uint64, archive bool) error {
	s.clipMu.Lock()
	defer s.clipMu.Unlock()
	s.mu.Lock()
	on := s.clipActive() && epoch == s.clipEpoch && (!archive || (s.files.on && s.files.folders))
	s.mu.Unlock()
	if !on {
		return clipfiles.ErrInvalid
	}
	s.stopImage()
	count, err := s.fileClipboard().WriteFiles(paths)
	if err != nil {
		return err
	}
	s.clipSelf, s.clipCount, s.clipLast = count, count, ""
	s.sys.Record(fmt.Sprintf("clipboard files from controller: %d", len(paths)))
	return nil
}

// readFiles 在 clipMu 下由剪贴板轮询调用。返回 true 表示这次变化是复制文件，不必再看文字和图片。
func (s *session2) readFiles() bool {
	cb := s.fileClipboard()
	s.mu.Lock()
	on := s.clipActive() && s.files.on
	epoch, folders := s.clipEpoch, s.files.folders
	s.mu.Unlock()
	if cb == nil || !on {
		return false
	}
	got, err := cb.ReadFiles()
	if err != nil || got.Count != s.clipCount || (!got.Concealed && len(got.Paths) == 0) {
		return false
	}
	s.clipLast = ""
	s.stopImage()
	var offered []string
	msg := map[string]any{"type": "clipboard_state", "enabled": true}
	if got.Concealed {
		msg["reason"] = "concealed"
	} else if files, skipped, ok := listFiles(got.Paths, folders); !ok {
		msg["reason"] = "too_many_files"
	} else {
		msg = map[string]any{"type": "clipboard_files", "files": files}
		if folders {
			hasFolder := false
			for _, file := range files {
				hasFolder = hasFolder || file.Directory
			}
			if hasFolder && skipped == 0 {
				offered = got.Paths
			} else if hasFolder {
				msg["files"] = []clipboardFile{}
				skipped = len(got.Paths)
			}
		}
		if skipped > 0 {
			msg["skipped"] = skipped
		}
		s.sys.Record(fmt.Sprintf("clipboard files offered to controller: %d", len(files)))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.clipActive() || epoch != s.clipEpoch || !s.files.on || folders != s.files.folders {
		return true
	}
	s.files.offered = offered
	if len(offered) > 0 {
		s.files.offer++
		if s.files.offer == 0 {
			s.files.offer++
		}
		s.files.count = got.Count
		msg["offer"] = s.files.offer
	}
	if data, err := json.Marshal(msg); err != nil || len(data) > MaxControlBytes {
		s.files.offered = nil
		s.send(map[string]any{"type": "clipboard_state", "enabled": true, "reason": "too_many_files"})
	} else {
		s.send(msg)
	}
	return true
}

type clipboardFile struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	Directory bool   `json:"directory,omitempty"`
}

// listFiles 旧控制端只接收普通文件。
func listFiles(paths []string, folders bool) (files []clipboardFile, skipped int, ok bool) {
	files = []clipboardFile{}
	bytes := 0
	for _, p := range paths {
		st, err := os.Lstat(p)
		if err != nil || (!st.Mode().IsRegular() && (!folders || !st.IsDir())) {
			skipped++
			continue
		}
		bytes += 2 * len(p)
		if len(files) >= maxClipboardFiles || bytes > maxClipboardPaths {
			return nil, 0, false
		}
		files = append(files, clipboardFile{Path: p, Name: filepath.Base(p), Size: st.Size(), Directory: st.IsDir()})
	}
	return files, skipped, true
}

// 只打包最近一次实际复制的内容，控制端只能带回编号，不能指定要读的目录。
func (s *session2) packFiles(offer uint32) {
	s.mu.Lock()
	defer s.mu.Unlock()
	receipt := map[string]any{"type": "clipboard_packed", "offer": offer}
	if offer == 0 || offer != s.files.offer || len(s.files.offered) == 0 || !s.clipActive() || !s.files.on || !s.files.folders || s.files.packing != nil {
		s.send(receipt)
		return
	}
	paths, count, epoch := s.files.offered, s.files.count, s.clipEpoch
	s.files.offered = nil
	ctx, cancel := context.WithTimeout(s.ctx, 2*time.Minute)
	s.files.packing = cancel
	archive := filepath.Join(s.files.dir, fmt.Sprintf("copied-%d.zip", offer))
	go func() {
		defer cancel()
		board := s.sys.Clipboard
		current := func() bool { n, err := board.ChangeCount(); return err == nil && n == count }
		ok := current() && clipfiles.Pack(ctx, archive, paths) == nil
		same := ok && current()
		s.mu.Lock()
		defer s.mu.Unlock()
		s.files.packing = nil
		if same && ctx.Err() == nil && s.clipActive() && s.clipEpoch == epoch && s.files.on && s.files.folders && s.files.offer == offer {
			receipt["path"] = archive
		} else if ok {
			_ = os.Remove(archive)
		}
		s.send(receipt)
	}()
}
