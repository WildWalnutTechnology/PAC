package screen

// Permissions 是系统给这个程序的两项许可（macOS 的「屏幕录制」和「辅助功能」）。
// 许可是给「负责的进程」的：经 pac-node 自带的 SSH 进来的命令，负责的进程是常驻的 pac-node。
type Permissions struct {
	ScreenRecording bool `json:"screenRecording"`
	Accessibility   bool `json:"accessibility"`
}

// Denials identify the missing system permission without requesting it for the helper.
func DeniedScreenRecording() *Error {
	return Errorf(CodeScreenRecording, "Screen Recording permission is unavailable for this capture. Check screen sharing in PAC on this Mac.")
}

func DeniedAccessibility() *Error {
	return Errorf(CodeAccessibility, "Accessibility permission is unavailable for remote input. Check remote input status in PAC on this Mac.")
}
