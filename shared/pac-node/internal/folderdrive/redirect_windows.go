package folderdrive

import (
	"os"
	"syscall"
)

func isRedirect(info os.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return !ok || st.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}
