//go:build !unix

package main

import "os"

func redirectStderr(*os.File) error { return nil }
