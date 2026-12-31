package relay

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Kind is which of a device's keys proves it to the control plane.
type Kind struct{ path, label string }

var (
	// GatewayKey is a device node's reverse-channel key: it lets a computer behind the
	// privacy gateway reach the device with no App open.
	GatewayKey = Kind{"/api/devices/gateway-relay-ticket", "pac-gw-relay:v1"}
	// ChannelKey is a collaborating device's signing key, for its hardware channel.
	ChannelKey = Kind{"/api/devices/channel-relay-ticket", "pac-ch-relay:v1"}
)

// ErrRefused means the control plane will not issue a ticket for this device and computer:
// the switch is off, the device was removed, or the computer left the privacy gateway.
var ErrRefused = errors.New("relay: ticket refused")

// SignedTicket asks the control plane for a one-use ticket to serverID ("server-…"),
// proving the device with a signature instead of an App session. The result goes to Dial.
func (c Client) SignedTicket(ctx context.Context, control string, kind Kind, deviceID, serverID string, key ed25519.PrivateKey) ([]byte, error) {
	u, err := url.Parse(control)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errInvalid
	}
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	ts := time.Now().UnixMilli()
	message := fmt.Sprintf("%s\n%s\n%s\n%d\n%s", kind.label, deviceID, serverID, ts, hex.EncodeToString(nonce))
	payload, _ := json.Marshal(map[string]any{
		"deviceId": deviceID, "serverId": serverID, "ts": ts, "nonce": hex.EncodeToString(nonce),
		"signature": base64.StdEncoding.EncodeToString(ed25519.Sign(key, []byte(message))),
	})
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(control, "/")+kind.path, bytes.NewReader(payload))
	if err != nil {
		return nil, errInvalid
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http().Do(req)
	if err != nil {
		if noNetwork(err) {
			return nil, offlineError{unavailable("ticket", res, err)}
		}
		return nil, unavailable("ticket", res, err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxJSON+1))
	switch {
	case err != nil && res.StatusCode == http.StatusOK && len(data) <= maxJSON:
		return nil, unavailable("ticket", nil, err)
	case err != nil || len(data) > maxJSON:
		return nil, errInvalid
	case res.StatusCode == http.StatusOK:
		return data, nil
	case res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusConflict || res.StatusCode == http.StatusNotFound:
		return nil, ErrRefused
	}
	return nil, unavailable("ticket", res, nil)
}
