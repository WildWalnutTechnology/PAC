//go:build darwin || windows

package main

import "errors"

// Standalone installation is Linux only. Never operate on PAC App services.
func stopForInstall(string, serviceConfig) error {
	return errors.New("use PAC on desktop")
}

func stopForUninstall(dir string, cfg serviceConfig) error {
	removeService(dir, cfg)
	return nil
}
