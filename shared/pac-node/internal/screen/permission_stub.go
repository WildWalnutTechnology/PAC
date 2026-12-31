//go:build !darwin || !cgo

package screen

// System permission prompts are only available on macOS with cgo.
func RequestPermission(string) {}
