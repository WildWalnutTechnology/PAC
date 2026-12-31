package screen

import (
	"errors"
	"os"
	"path/filepath"
	"time"
)

func setAudioPrompt(path string, ask bool) bool {
	if path == "" {
		return false
	}
	if !ask {
		err := os.Remove(path)
		return err == nil || errors.Is(err, os.ErrNotExist)
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".screen-ask-audio-*")
	if err != nil {
		return false
	}
	defer os.Remove(f.Name())
	return f.Close() == nil && os.Rename(f.Name(), path) == nil
}

// The control session already holds the exclusive input lock. Consume before
// presenting the panel, including on timeout, cancellation or lock screen.
func takeAudioPrompt(path string, now time.Time) bool {
	if path == "" {
		return false
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || !ownedPrivate(info, true) || os.Remove(path) != nil {
		return false
	}
	age := now.Sub(info.ModTime())
	return info.Size() == 0 && age >= 0 && age < 5*time.Minute
}
