package tunnel

import (
	"context"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/pion/transport/v3"
	"github.com/pion/transport/v3/stdnet"
)

// Clash 一类代理的 TUN 会接管公网路由。没有指定本机地址的 UDP 套接字（查 STUN、连 TURN 用的）被它收走，
// 多半没有回应，节点就不知道自己的公网地址，两端都在 NAT 后面时打不通。TUN 开着时，远控的 UDP 套接字
// 绑到物理网卡，其余流量（SSH、中继、TURN 的 TCP）仍按系统路由走。
//
// 只认地址在 198.18.0.0/15 的虚拟网卡：这一段留给测试用途，代理软件拿来做 TUN 和 fake-ip。
// 公司 VPN 不用它，所以不会被绕过。

// systemRouteFile 放在状态目录里时关掉这个行为，建下一条连接时生效。
const systemRouteFile = "screen-system-route"

var proxyTUNRange = netip.MustParsePrefix("198.18.0.0/15")

// 这两个地址只有在系统解析器返回 fake-ip 时才用，经物理网卡查询 STUN 和 TURN 的真实地址。
var realDNSServers = []string{"223.5.5.5:53", "1.1.1.1:53"}

func isProxyTUNAddr(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	return ok && proxyTUNRange.Contains(addr.Unmap())
}

// physicalUDPEnabled 每次建连接时读，改开关不用重启节点。
func physicalUDPEnabled(stateDir string) bool {
	if os.Getenv("PAC_NET_PHYSICAL_UDP") == "off" {
		return false
	}
	_, err := os.Stat(filepath.Join(stateDir, systemRouteFile))
	return err != nil
}

// proxyTUNActive 问系统：去公网的 UDP 会不会从代理的 TUN 出去。连接 UDP 套接字不发包。
func proxyTUNActive() bool {
	c, err := net.Dial("udp4", "162.159.207.0:3478")
	if err != nil {
		return false
	}
	defer c.Close()
	local, ok := c.LocalAddr().(*net.UDPAddr)
	return ok && isProxyTUNAddr(local.IP)
}

// physicalNet 是 pion 的网络层：UDP 套接字绑到物理网卡，其余沿用标准实现。
type physicalNet struct {
	*stdnet.Net
	// outlet 是没有指定本机地址的套接字用的网卡（STUN 和 TURN）。
	outlet int
	// owners 是物理网卡上的地址各属于哪块网卡。
	owners map[netip.Addr]int
}

// newPhysicalNet 在代理的 TUN 接管了公网路由、又找得到物理出口时返回网络层，否则返回 nil。
func newPhysicalNet() (*physicalNet, string) {
	if !proxyTUNActive() {
		return nil, ""
	}
	outlet := physicalOutlet()
	if outlet == nil {
		return nil, ""
	}
	std, err := stdnet.NewNet()
	if err != nil {
		return nil, ""
	}
	n := &physicalNet{Net: std, outlet: outlet.Index, owners: map[netip.Addr]int{}}
	ifaces, _ := std.Interfaces()
	for _, i := range ifaces {
		if !isPhysical(i.Interface) {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			if p, err := netip.ParsePrefix(a.String()); err == nil {
				n.owners[p.Addr().Unmap()] = i.Index
			}
		}
	}
	return n, outlet.Name
}

// indexFor 是绑在 ip 上的套接字该用的网卡；0 表示不绑（虚拟网卡和回环上的地址）。
func (n *physicalNet) indexFor(ip net.IP) int {
	if len(ip) == 0 || ip.IsUnspecified() {
		return n.outlet
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return 0
	}
	return n.owners[addr.Unmap()]
}

func (n *physicalNet) listen(network string, addr *net.UDPAddr) (*net.UDPConn, error) {
	if addr == nil {
		addr = &net.UDPAddr{}
	}
	index := n.indexFor(addr.IP)
	if index == 0 {
		return net.ListenUDP(network, addr)
	}
	lc := net.ListenConfig{Control: bindControl(index)}
	c, err := lc.ListenPacket(context.Background(), network, addr.String())
	if err != nil {
		return nil, err
	}
	return c.(*net.UDPConn), nil
}

func (n *physicalNet) ListenUDP(network string, addr *net.UDPAddr) (transport.UDPConn, error) {
	c, err := n.listen(network, addr)
	if err != nil {
		return nil, err // 不能返回装着 nil 指针的接口
	}
	return c, nil
}

func (n *physicalNet) ListenPacket(network, address string) (net.PacketConn, error) {
	addr, err := net.ResolveUDPAddr(network, address)
	if err != nil {
		return nil, err
	}
	return n.ListenUDP(network, addr)
}

// ResolveUDPAddr：代理的 fake-ip 只在 TUN 里有意义，从物理网卡发不到，要换成真实地址。
func (n *physicalNet) ResolveUDPAddr(network, address string) (*net.UDPAddr, error) {
	addr, err := net.ResolveUDPAddr(network, address)
	if err != nil || !isProxyTUNAddr(addr.IP) {
		return addr, err
	}
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	for _, server := range realDNSServers {
		ip, lookupErr := n.lookup(server, host)
		if lookupErr == nil {
			return &net.UDPAddr{IP: ip, Port: addr.Port}, nil
		}
		err = lookupErr
	}
	return nil, err
}

func (n *physicalNet) lookup(server, host string) (net.IP, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	r := net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		d := net.Dialer{Control: bindControl(n.outlet)}
		return d.DialContext(ctx, network, server)
	}}
	ips, err := r.LookupNetIP(ctx, "ip4", host)
	if err != nil {
		return nil, err
	}
	for _, ip := range ips {
		if ip = ip.Unmap(); !proxyTUNRange.Contains(ip) {
			return ip.AsSlice(), nil
		}
	}
	return nil, &net.DNSError{Err: "only proxy addresses", Name: host, Server: server}
}

type socketControl = func(network, address string, c syscall.RawConn) error
