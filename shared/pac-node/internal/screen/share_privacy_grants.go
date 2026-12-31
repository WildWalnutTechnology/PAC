package screen

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
)

// 哪些控制端可以远程开关这台设备的隐私屏。只能在本机的确认框里、远程输入生效之前允许，
// 和「记住此控制端」分开保存：信任一个控制端不等于让它遮住本机屏幕。

const (
	privacyGrantFileName = "screen-privacy-grants.json"
	maxPrivacyGrants     = 256
)

func privacyGrantFile() string {
	if !fileStoreAvailable() {
		return ""
	}
	return filepath.Join(filepath.Dir(currentGrantFile()), privacyGrantFileName)
}

func readPrivacyGrants(path string) ([]string, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|oNoFollow, 0)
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
	if !st.Mode().IsRegular() || !ownedPrivate(st, true) {
		return nil, errors.New("隐私屏授权文件的权限不对，已忽略。")
	}
	var ids []string
	if err := json.NewDecoder(io.LimitReader(f, 64<<10)).Decode(&ids); err != nil {
		return nil, errors.New("隐私屏授权文件已损坏。")
	}
	return ids, nil
}

// remotePrivacyAllowed 说 id 这个控制端能不能远程开关隐私屏。读不出来就当不能。
func remotePrivacyAllowed(id string) bool {
	path := privacyGrantFile()
	if path == "" || !validDigest(id) {
		return false
	}
	ids, err := readPrivacyGrants(path)
	return err == nil && slices.Contains(ids, id)
}

func setRemotePrivacy(id string, allowed bool) error {
	path := privacyGrantFile()
	if path == "" || !validDigest(id) {
		return errNoGrantStore
	}
	unlock, err := lockGrantFile(path)
	if err != nil {
		return err
	}
	defer unlock()
	ids, err := readPrivacyGrants(path)
	if err != nil && allowed {
		return err // 撤销时改写成空表，坏文件不能留住授权。
	}
	if slices.Contains(ids, id) == allowed && err == nil {
		return nil
	}
	ids = slices.DeleteFunc(ids, func(s string) bool { return s == id || !validDigest(s) })
	if allowed {
		if len(ids) >= maxPrivacyGrants {
			return errors.New("隐私屏授权过多，请先撤销不用的控制端。")
		}
		ids = append(ids, id)
	}
	if ids == nil {
		ids = []string{}
	}
	data, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".screen-privacy-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err = tmp.Chmod(0o600); err == nil {
		_, err = tmp.Write(data)
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
