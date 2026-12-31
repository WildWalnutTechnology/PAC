//go:build darwin && cgo

package screen

import "path/filepath"

// This marker requests a local dialog, never permission to capture. A viewer must
// not consume it or show a consent dialog that another active controller can click.
func audioPromptPath(control, trusted bool) string {
	if !control || !trusted || !fileStoreAvailable() {
		return ""
	}
	return filepath.Join(filepath.Dir(currentGrantFile()), "screen-ask-audio-once")
}
