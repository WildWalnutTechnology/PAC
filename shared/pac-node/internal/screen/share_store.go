package screen

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

// 「记住此控制端」的授权存在节点状态目录下的 screen-grants.json（0600）。
//
// 文件只防误用（别的程序、别的用户不小心改到），不防同一用户下的恶意程序：同一用户本来就能
// 改这个文件，也能直接读写这台设备上的一切（SSH 开关打开时云电脑同样如此）。

const shareGrantFileName = "screen-grants.json"

var (
	grantFileMu sync.Mutex
	grantFile   string
)

// SetShareGrantDir 把授权存在 dir 下（节点状态目录，即 ssh.json 所在的目录）。
func SetShareGrantDir(dir string) {
	grantFileMu.Lock()
	defer grantFileMu.Unlock()
	grantFile = ""
	if dir != "" {
		grantFile = filepath.Join(dir, shareGrantFileName)
	}
}

func currentGrantFile() string {
	grantFileMu.Lock()
	defer grantFileMu.Unlock()
	return grantFile
}

// fileStoreAvailable：设了状态目录，且它是本用户的一个真目录。
func fileStoreAvailable() bool {
	path := currentGrantFile()
	if path == "" {
		return false
	}
	st, err := os.Lstat(filepath.Dir(path))
	return err == nil && st.IsDir() && ownedPrivate(st, false)
}

// ShareStoreAvailable 说这台设备能不能记住控制端：要有状态目录。
func ShareStoreAvailable() bool { return fileStoreAvailable() }

func readShareGrantData(id string) ([]byte, error) {
	if !fileStoreAvailable() {
		return nil, errNoGrantStore
	}
	grants, err := readGrantFile()
	if err != nil {
		return nil, err
	}
	if id == "" {
		if grants == nil {
			grants = []json.RawMessage{}
		}
		return json.Marshal(grants)
	}
	for _, raw := range grants {
		if grantIDOf(raw) == id {
			return raw, nil
		}
	}
	return nil, nil
}

func writeShareGrant(id, previous, revision string, data []byte) error {
	if !fileStoreAvailable() {
		return errNoGrantStore
	}
	grantFileMu.Lock()
	defer grantFileMu.Unlock()
	unlock, err := lockGrantFile(grantFile)
	if err != nil {
		return err
	}
	defer unlock()
	grants, err := readGrantFileLocked()
	if err != nil {
		return err
	}
	found := -1
	for i, raw := range grants {
		if grantIDOf(raw) == id {
			found = i
		}
	}
	// 按修订号比较后再写：没有旧记录时只能新增，有旧记录时它必须还是读到的那一条。
	switch {
	case previous == "" && found >= 0:
		return errors.New("屏幕授权记录已存在。")
	case previous != "" && (found < 0 || grantCreatedOf(grants[found]) != previous):
		return errors.New("屏幕授权记录已改变。")
	}
	if found >= 0 {
		grants[found] = data
	} else {
		grants = append(grants, data)
	}
	return writeGrantFileLocked(grants)
}

func removeShareGrant(id string) error {
	if !fileStoreAvailable() {
		return errNoGrantStore
	}
	grantFileMu.Lock()
	var grants []json.RawMessage
	unlock, err := lockGrantFile(grantFile)
	if err == nil {
		grants, err = readGrantFileLocked()
		if err == nil {
			kept := grants[:0]
			for _, raw := range grants {
				if grantIDOf(raw) != id {
					kept = append(kept, raw)
				}
			}
			if len(kept) != len(grants) {
				err = writeGrantFileLocked(kept)
			}
		}
		unlock()
	}
	grantFileMu.Unlock()
	if err == nil {
		notifyShareGrantRevoked(id)
	}
	return err
}

var errNoGrantStore = errors.New("这台设备无法保存屏幕授权，请在被控设备上逐次确认共享。")

type grantFileContent struct {
	Version int               `json:"version"`
	Grants  []json.RawMessage `json:"grants"`
}

func readGrantFile() ([]json.RawMessage, error) {
	grantFileMu.Lock()
	defer grantFileMu.Unlock()
	return readGrantFileLocked()
}

func readGrantFileLocked() ([]json.RawMessage, error) {
	f, err := os.OpenFile(grantFile, os.O_RDONLY|oNoFollow, 0)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	// 别人能写的、不是本用户的、不是普通文件的记录一律不信。
	if !st.Mode().IsRegular() || !ownedPrivate(st, true) {
		return nil, errors.New("屏幕授权文件的权限不对（应为本用户的 0600 文件），已忽略。")
	}
	if st.Size() > 1<<20 {
		return nil, errors.New("屏幕授权文件过大。")
	}
	var content grantFileContent
	if err := json.NewDecoder(f).Decode(&content); err != nil {
		return nil, errors.New("屏幕授权文件已损坏。")
	}
	if content.Version != 1 {
		return nil, errors.New("屏幕授权文件的版本不认识。")
	}
	return content.Grants, nil
}

func writeGrantFileLocked(grants []json.RawMessage) error {
	if grants == nil {
		grants = []json.RawMessage{}
	}
	data, err := json.MarshalIndent(grantFileContent{Version: 1, Grants: grants}, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(grantFile), ".screen-grants-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err = tmp.Chmod(0o600); err == nil {
		_, err = tmp.Write(append(data, '\n'))
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), grantFile)
}

func grantIDOf(raw json.RawMessage) string {
	var g struct{ ID string }
	_ = json.Unmarshal(raw, &g)
	return g.ID
}

func grantCreatedOf(raw json.RawMessage) string {
	var g struct{ Created string }
	_ = json.Unmarshal(raw, &g)
	return g.Created
}
