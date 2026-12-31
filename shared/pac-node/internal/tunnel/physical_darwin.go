//go:build darwin && !ios

package tunnel

import (
	"net"
	"strings"
	"syscall"

	"golang.org/x/net/route"
	"golang.org/x/sys/unix"
)

// isPhysical：macOS 上以太网、Wi-Fi 和 USB 共享都叫 enN。utun、bridge、awdl、vmnet 不算。
func isPhysical(i net.Interface) bool {
	return strings.HasPrefix(i.Name, "en") && len(i.HardwareAddr) == 6 &&
		i.Flags&net.FlagUp != 0 && i.Flags&(net.FlagLoopback|net.FlagPointToPoint) == 0
}

// physicalOutlet 找物理网卡上的 IPv4 默认路由。TUN 用更细的路由接管公网，原来的默认路由还在。
// 有几条时，系统的主默认路由优先于限定网卡（IFSCOPE）的那些。
func physicalOutlet() *net.Interface {
	rib, err := route.FetchRIB(syscall.AF_INET, route.RIBTypeRoute, 0)
	if err != nil {
		return nil
	}
	messages, err := route.ParseRIB(route.RIBTypeRoute, rib)
	if err != nil {
		return nil
	}
	var scoped *net.Interface
	for _, m := range messages {
		r, ok := m.(*route.RouteMessage)
		if !ok || r.Flags&unix.RTF_UP == 0 || r.Flags&unix.RTF_GATEWAY == 0 || !isDefaultRoute(r) {
			continue
		}
		i, err := net.InterfaceByIndex(r.Index)
		if err != nil || !isPhysical(*i) {
			continue
		}
		if r.Flags&unix.RTF_IFSCOPE == 0 {
			return i
		}
		if scoped == nil {
			scoped = i
		}
	}
	return scoped
}

func isDefaultRoute(r *route.RouteMessage) bool {
	if len(r.Addrs) <= syscall.RTAX_NETMASK {
		return false
	}
	dst, ok := r.Addrs[syscall.RTAX_DST].(*route.Inet4Addr)
	if !ok || dst.IP != [4]byte{} {
		return false
	}
	mask, ok := r.Addrs[syscall.RTAX_NETMASK].(*route.Inet4Addr)
	return !ok || mask.IP == [4]byte{}
}

func bindControl(index int) socketControl {
	return func(network, _ string, c syscall.RawConn) error {
		var bindErr error
		err := c.Control(func(fd uintptr) {
			if strings.HasSuffix(network, "6") {
				bindErr = unix.SetsockoptInt(int(fd), unix.IPPROTO_IPV6, unix.IPV6_BOUND_IF, index)
			} else {
				bindErr = unix.SetsockoptInt(int(fd), unix.IPPROTO_IP, unix.IP_BOUND_IF, index)
			}
		})
		if err != nil {
			return err
		}
		return bindErr
	}
}
