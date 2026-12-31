package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"

	"github.com/wuzihuang/pac/pac-node/internal/clipfiles"
	"github.com/wuzihuang/pac/pac-node/internal/screen"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
)

// The local desktop broker supplies the private staging paths. Neither the renderer nor
// the remote peer chooses a source path. The system pasteboard is read again before packing.
func cmdClipboardTransfer(ctx context.Context) error {
	if os.Getenv(sshd.EnvPeer) != "" || os.Getenv(sshd.EnvSession) != "" || os.Getenv(envNodeBin) != "" {
		return errors.New("local clipboard only")
	}
	var req struct {
		Action        string
		Count         int64
		Archive, Dest string
		Paths         []string
	}
	if err := json.NewDecoder(io.LimitReader(os.Stdin, 1<<20)).Decode(&req); err != nil {
		return clipfiles.ErrInvalid
	}
	out := json.NewEncoder(os.Stdout)
	if req.Action == "unpack" {
		paths, err := clipfiles.Unpack(ctx, req.Archive, req.Dest)
		if err != nil {
			return clipfiles.ErrInvalid
		}
		return out.Encode(paths)
	}
	board, err := screen.SystemClipboard()
	files, ok := board.(screen.FileClipboard)
	if err != nil || !ok {
		return clipfiles.ErrInvalid
	}
	if req.Action == "copy" {
		if len(req.Paths) == 0 || len(req.Paths) > clipfiles.MaxRoots {
			return clipfiles.ErrInvalid
		}
		if _, err := files.WriteFiles(req.Paths); err != nil {
			return clipfiles.ErrInvalid
		}
		return out.Encode(true)
	}
	got, err := files.ReadFiles()
	if err != nil || got.Concealed {
		return clipfiles.ErrInvalid
	}
	if req.Action == "inspect" {
		if len(got.Paths) > clipfiles.MaxRoots {
			return out.Encode(map[string]any{"kind": "too-many"})
		}
		kind := "empty"
		for _, p := range got.Paths {
			if !filepath.IsAbs(p) {
				return clipfiles.ErrInvalid
			}
			st, err := os.Lstat(p)
			if err != nil || (!st.IsDir() && !st.Mode().IsRegular()) {
				return clipfiles.ErrInvalid
			}
			if st.IsDir() {
				kind = "folders"
			} else if kind == "empty" {
				kind = "files"
			}
		}
		return out.Encode(map[string]any{"kind": kind, "count": got.Count})
	}
	if req.Action != "pack" || got.Count != req.Count || len(got.Paths) == 0 {
		return clipfiles.ErrInvalid
	}
	if err := clipfiles.Pack(ctx, req.Archive, got.Paths); err != nil {
		return clipfiles.ErrInvalid
	}
	if count, err := board.ChangeCount(); err != nil || count != got.Count {
		os.Remove(req.Archive)
		return clipfiles.ErrInvalid
	}
	return out.Encode(true)
}
