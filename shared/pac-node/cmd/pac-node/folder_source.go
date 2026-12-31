package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os"

	"github.com/wuzihuang/pac/pac-node/internal/folderdrive"
	"github.com/wuzihuang/pac/pac-node/internal/sshd"
)

// Only the local PAC App's trusted file chooser supplies the initial path. All subsequent
// messages use node numbers. Closing the private pipe drops the root and every issued ID.
func cmdFolderSource(ctx context.Context) error {
	if os.Getenv(sshd.EnvPeer) != "" || os.Getenv(sshd.EnvSession) != "" || os.Getenv(envNodeBin) != "" {
		return folderdrive.ErrDenied
	}
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 4096), 32<<10)
	var directory string
	if !in.Scan() || json.Unmarshal(in.Bytes(), &directory) != nil {
		return folderdrive.ErrDenied
	}
	source, err := folderdrive.Open(directory)
	if err != nil {
		return folderdrive.ErrDenied
	}
	defer source.Close()
	out := json.NewEncoder(os.Stdout)
	if err := out.Encode(true); err != nil {
		return err
	}
	for in.Scan() && ctx.Err() == nil {
		var q folderdrive.Query
		if json.Unmarshal(in.Bytes(), &q) != nil {
			return folderdrive.ErrDenied
		}
		data, err := source.Respond(ctx, q)
		if err != nil {
			data = nil
		}
		if err := out.Encode(data); err != nil {
			return err
		}
	}
	return in.Err()
}
