//go:build darwin && cgo

package screen

/*
#include <stdlib.h>
void pac_post_grant_revoked(const char *id);
*/
import "C"
import "unsafe"

// notifyShareGrantRevoked 发一个分布式通知，正在用这份授权的会话立刻结束。
func notifyShareGrantRevoked(id string) {
	key := C.CString(id)
	defer C.free(unsafe.Pointer(key))
	C.pac_post_grant_revoked(key)
}
