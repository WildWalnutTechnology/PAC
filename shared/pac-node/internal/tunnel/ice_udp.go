package tunnel

import (
	"net"
	"sync"
	"time"

	"github.com/pion/transport/v3"
)

// Pion sends STUN on its ICE task loop. A full UDP send buffer on a dead
// route must not pin that loop and PeerConnection.Close until node shutdown.
type iceNet struct{ transport.Net }

func (n iceNet) ListenUDP(network string, addr *net.UDPAddr) (transport.UDPConn, error) {
	conn, err := n.Net.ListenUDP(network, addr)
	if err != nil {
		return nil, err
	}
	return &iceUDPConn{UDPConn: conn}, nil
}

// Pion uses a connected UDP socket for TURN over DTLS.
func (n iceNet) DialUDP(network string, local, remote *net.UDPAddr) (transport.UDPConn, error) {
	conn, err := n.Net.DialUDP(network, local, remote)
	if err != nil {
		return nil, err
	}
	return &iceUDPConn{UDPConn: conn}, nil
}

// TURN over UDP uses ListenPacket instead of ListenUDP.
func (n iceNet) ListenPacket(network, address string) (net.PacketConn, error) {
	switch network {
	case "udp", "udp4", "udp6":
		addr, err := n.ResolveUDPAddr(network, address)
		if err != nil {
			return nil, err
		}
		return n.ListenUDP(network, addr)
	default:
		return n.Net.ListenPacket(network, address)
	}
}

type iceUDPConn struct {
	transport.UDPConn
	writeMu sync.Mutex

	// DTLS cancels pending I/O by changing deadlines concurrently with Write.
	// Never hold this lock across a blocking send.
	deadlineMu sync.Mutex
	requested  time.Time
	limit      time.Time
}

const iceWriteTimeout = 2 * time.Second

func (c *iceUDPConn) SetDeadline(t time.Time) error {
	if err := c.UDPConn.SetReadDeadline(t); err != nil {
		return err
	}
	return c.SetWriteDeadline(t)
}

func (c *iceUDPConn) SetWriteDeadline(t time.Time) error {
	c.deadlineMu.Lock()
	defer c.deadlineMu.Unlock()
	c.requested = t
	return c.applyWriteDeadline()
}

func (c *iceUDPConn) applyWriteDeadline() error {
	d := c.requested
	if !c.limit.IsZero() && (d.IsZero() || c.limit.Before(d)) {
		d = c.limit
	}
	return c.UDPConn.SetWriteDeadline(d)
}

func (c *iceUDPConn) Write(b []byte) (int, error) {
	return c.write(func() (int, error) { return c.UDPConn.Write(b) })
}

func (c *iceUDPConn) WriteTo(b []byte, addr net.Addr) (int, error) {
	return c.write(func() (int, error) { return c.UDPConn.WriteTo(b, addr) })
}

func (c *iceUDPConn) write(send func() (int, error)) (int, error) {
	// Concurrent packets must not keep extending a blocked check's deadline.
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	c.deadlineMu.Lock()
	c.limit = time.Now().Add(iceWriteTimeout)
	err := c.applyWriteDeadline()
	c.deadlineMu.Unlock()
	defer func() {
		c.deadlineMu.Lock()
		c.limit = time.Time{}
		c.deadlineMu.Unlock()
	}()
	if err != nil {
		return 0, err
	}
	return send()
}
