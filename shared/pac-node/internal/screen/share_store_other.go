//go:build !unix

package screen

import "os"

const oNoFollow = 0

// 没有 Unix 权限位的平台：状态目录本身由安装时的 ACL 限定为本用户，这里只要求是普通文件或目录。
func ownedPrivate(st os.FileInfo, file bool) bool {
	if file {
		return st.Mode().IsRegular()
	}
	return st.IsDir()
}

// lockGrantFile：没有 flock 的平台只靠进程内的锁和临时文件改名；下一个平台实现时补上 LockFileEx。
func lockGrantFile(string) (func(), error) { return func() {}, nil }
