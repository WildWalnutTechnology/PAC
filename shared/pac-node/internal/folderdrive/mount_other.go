//go:build !darwin && !windows

package folderdrive

func SystemMount() Mount { return nil }
