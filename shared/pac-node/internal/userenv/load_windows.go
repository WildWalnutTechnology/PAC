package userenv

import "os"

func Load() Env {
	home, _ := os.UserHomeDir()
	shell := os.Getenv("COMSPEC")
	if shell == "" {
		shell = "cmd.exe"
	}
	return Env{Shell: shell, Home: home, Vars: os.Environ()}
}
