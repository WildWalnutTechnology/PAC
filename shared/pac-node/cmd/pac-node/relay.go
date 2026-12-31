package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"

	"github.com/wuzihuang/pac/pac-node/internal/relay"
	"github.com/wuzihuang/pac/pac-node/internal/tunnel"
)

func cmdRelay(ctx context.Context, cmd string, args []string) error {
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	base := os.Getenv("PAC_CONTROL_PLANE_URL")
	switch cmd {
	case "relay-gateway":
		addr := fs.String("listen", ":443", "TLS listen address")
		cert := fs.String("cert", "", "TLS certificate chain")
		key := fs.String("key", "", "TLS private key")
		fs.Parse(args)
		if fs.NArg() != 0 {
			return errors.New("unexpected gateway arguments")
		}
		return relay.Serve(ctx, base, os.Getenv("PAC_RELAY_SECRET"), *addr, *cert, *key)
	case "relay-cloud":
		wake, stop := relay.WatchPolicyChanges()
		defer stop()
		fs.Usage = func() {
			fmt.Fprintln(fs.Output(), "Usage: pac-node relay-cloud (Linux: SIGUSR1 refreshes standby offers and wakes pending retries, NOTIFY_SOCKET reports relay readiness)")
		}
		fs.Parse(args)
		if fs.NArg() != 0 {
			return errors.New("unexpected cloud arguments")
		}
		token := os.Getenv("PAC_REGISTRATION_TOKEN")
		if token == "" {
			token = os.Getenv("PAC_RUNTIME_TOKEN")
		}
		return relay.Cloud(ctx, base, os.Getenv("PAC_SERVER_ID"), token, wake)
	default:
		file := fs.String("ticket-file", "", "private JSON ticket file")
		fs.Parse(args)
		if fs.NArg() != 0 || *file == "" {
			return errors.New("relay-connect needs --ticket-file")
		}
		conn, err := relay.DialFile(ctx, *file)
		if err != nil {
			return err
		}
		stop := context.AfterFunc(ctx, func() { conn.Close() })
		defer stop()
		return tunnel.Bridge(conn, os.Stdin, os.Stdout)
	}
}
