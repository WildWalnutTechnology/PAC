package sshd

import (
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// Only the protocol-2 command built by computer-link/screen.ts. Do not send
// its controller key or a PAC executable path with spaces through cmd.exe.
const EnvWindowsShare = "PAC_NODE_WINDOWS_SHARE"
const EnvWindowsH264 = "PAC_WINDOWS_H264"

func reservedScreenVariable(name string, windows bool) bool {
	if windows {
		name = strings.ToUpper(name)
		if name == EnvWindowsShare || name == EnvWindowsH264 {
			return true
		}
	}
	return name == EnvPeerFingerprint || name == "PAC_SCREEN_CONTROLLER_KEY" || name == "PAC_NODE_SCREEN_TARGET"
}

var windowsShareArgs = regexp.MustCompile(`^(?:set "PAC_SCREEN_CONTROLLER_KEY=([A-Za-z0-9_-]{87})" && )?"%PAC_NODE_BIN%" ` +
	`(screen share --protocol 2 --mode (?:view|control)(?: --display (?:[1-9]|1[0-6]))?` +
	`(?: --quality (?:auto|smooth|balanced|high|original))?(?: --codec (?:jpeg|h264))?(?: --viewport [1-9]\d{0,4}x[1-9]\d{0,4})?(?: --takeover)?)$`)

func windowsShareCommand(command string, trustedEnv []string) (*exec.Cmd, string, bool) {
	if !strings.HasPrefix(command, `"%PAC_NODE_BIN%" screen share`) &&
		!strings.HasPrefix(command, `set "PAC_SCREEN_CONTROLLER_KEY=`) {
		return nil, "", false
	}
	if len(command) <= 512 && screenChannelEnabled(trustedEnv) {
		if m := windowsShareArgs.FindStringSubmatch(command); m != nil {
			// The child probes hardware before offering H.264. Only the
			// optional software encoder needs a local environment opt-in.
			return screenProgram(trustedEnv, strings.Split(m[2], " ")), m[1], true
		}
	}
	return nil, "", true
}

// Only the one-shot calls emitted by computer-link/screen.ts. The executable, screen
// switch, peer and log still come from the node. Text and actions travel on stdin.
// A direct spawn saves a shell per frame and avoids cmd.exe re-quoting paths with spaces.
var agentScreenArgs = regexp.MustCompile(`^(?:info|` +
	`snapshot (?:--json|--out -) --display \d+ --max-width \d+(?: --region \d+,\d+,\d+,\d+)?|` +
	`input --display \d+ --max-width \d+(?: --view [0-9a-f]{32} --since [1-9]\d{0,15}| --snapshot --view [0-9a-f]{32}(?: --since [1-9]\d{0,15})?(?: --out -)?)?|` +
	`windows(?: --focus [A-Za-z0-9_.:-]{1,64})?|clipboard (?:get|set))$`)

func parseAgentScreenArgs(command string, windows bool) []string {
	if len(command) > 512 {
		return nil
	}
	prefix := `test -x "$PAC_NODE_BIN" && exec "$PAC_NODE_BIN" screen `
	if windows {
		prefix = `"%PAC_NODE_BIN%" screen `
	}
	tail, ok := strings.CutPrefix(command, prefix)
	if !ok || !agentScreenArgs.MatchString(tail) {
		return nil
	}
	return append([]string{"screen"}, strings.Split(tail, " ")...)
}

func agentScreenCommand(command string, trustedEnv []string) *exec.Cmd {
	args := parseAgentScreenArgs(command, runtime.GOOS == "windows")
	if args == nil {
		return nil
	}
	return screenProgram(trustedEnv, args)
}

func screenProgram(trustedEnv, args []string) *exec.Cmd {
	if path := screenBinary(trustedEnv); path != "" {
		return makeScreenCommand(path, args)
	}
	return nil
}

func screenBinary(trustedEnv []string) string {
	for _, entry := range trustedEnv {
		if path, ok := strings.CutPrefix(entry, "PAC_NODE_BIN="); ok && filepath.IsAbs(path) {
			return path
		}
	}
	return ""
}
