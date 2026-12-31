//go:build !darwin || ios

package tunnel

import "net"

// 其他系统暂不绑定物理网卡：physicalOutlet 为空时沿用系统路由。
func isPhysical(net.Interface) bool  { return false }
func physicalOutlet() *net.Interface { return nil }
func bindControl(int) socketControl  { return nil }
