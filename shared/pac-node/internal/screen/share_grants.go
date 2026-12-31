package screen

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"
)

// The authenticated ACO supplies its controller's public-key hash on the command it launches.
const ControllerKeyEnv = "PAC_SCREEN_CONTROLLER_KEY"
const TargetDeviceEnv = "PAC_NODE_SCREEN_TARGET"

type ShareGrant struct {
	ID         string `json:"id"`
	Controller string `json:"controller"`
	Peer       string `json:"peer"`
	Mode       string `json:"mode"`
	Created    string `json:"created"`
}

type ShareIdentity struct {
	Controller       string
	PeerFingerprint  string
	Target           string
	StoreUnavailable bool
	ScreenConfigPath string
}

// DesktopUnlock belongs only to an approved controller's live connection.
// Prepare must verify the system field before the controller asks for input.
// Submit must verify it again. Its return value only means submission was possible.
type DesktopUnlock struct {
	Binding string // Controller, target, peer and permission revision. Never a credential.
	State   func() string
	Prepare func() bool
	Submit  func([]byte) bool
}

// SessionBinding is empty unless the controller, peer and target are all bound.
func (s ShareIdentity) SessionBinding() string { return s.grantID() }

func (s ShareIdentity) grantID() string {
	if s.Target == "" || strings.ContainsRune(s.Target, 0) || !validDigest(s.Controller) || !strings.HasPrefix(s.PeerFingerprint, "SHA256:") {
		return ""
	}
	key, err := base64.RawStdEncoding.Strict().DecodeString(strings.TrimPrefix(s.PeerFingerprint, "SHA256:"))
	if err != nil || len(key) != sha256.Size {
		return ""
	}
	id := sha256.Sum256([]byte(s.PeerFingerprint + "\x00" + s.Target + "\x00" + s.Controller))
	return hex.EncodeToString(id[:])
}

func validDigest(s string) bool {
	if len(s) != 2*sha256.Size || strings.ToLower(s) != s {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

func (g ShareGrant) valid() bool {
	if !validDigest(g.ID) || !validDigest(g.Controller) || (g.Mode != "view" && g.Mode != "control") {
		return false
	}
	_, err := time.Parse(time.RFC3339Nano, g.Created)
	return err == nil
}

func ListShareGrants() ([]ShareGrant, error) {
	data, err := readShareGrantData("")
	if err != nil {
		return nil, err
	}
	var grants []ShareGrant
	if err := json.Unmarshal(data, &grants); err != nil {
		return nil, err
	}
	for _, g := range grants {
		if !g.valid() {
			return nil, errors.New("屏幕授权记录无效。")
		}
	}
	sort.Slice(grants, func(i, j int) bool { return grants[i].Created > grants[j].Created })
	return grants, nil
}

func RevokeShareGrant(id string) error {
	if !validDigest(id) {
		return errors.New("无效的屏幕授权标识。")
	}
	// 先撤掉远程开隐私屏的权限：下面失败时也不能留着它。
	if fileStoreAvailable() {
		if err := setRemotePrivacy(id, false); err != nil {
			return err
		}
	}
	return removeShareGrant(id)
}

type shareTrust struct {
	id             string
	controller     string
	peer           string
	current        *ShareGrant
	screenConfig   string
	screenApproved bool
}

func grantFor(id string) (*ShareGrant, error) {
	data, err := readShareGrantData(id)
	if err != nil || len(data) == 0 {
		return nil, err
	}
	var g ShareGrant
	if err = json.Unmarshal(data, &g); err != nil {
		return nil, err
	}
	if !g.valid() || g.ID != id {
		return nil, errors.New("屏幕授权记录无效。")
	}
	return &g, nil
}

func openShareTrust(identity ShareIdentity, peer string) shareTrust {
	screenApproved := identity.ScreenConfigPath != "" && RequireOn(identity.ScreenConfigPath) == nil
	trust := shareTrust{
		screenConfig:   identity.ScreenConfigPath,
		screenApproved: screenApproved,
	}
	id := identity.grantID()
	if id == "" {
		return trust
	}
	g, err := grantFor(id)
	if err != nil || (g != nil && g.Controller != identity.Controller) {
		return trust
	}
	trust.id = id
	trust.controller = identity.Controller
	trust.peer = peer
	trust.current = g
	return trust
}

func (s *shareTrust) allows(control bool) bool {
	if s.screenApproved {
		return true
	}
	return s.current != nil && (!control || s.current.Mode == "control")
}

// CanTakeoverShare reports whether this cryptographically verified controller
// already holds unattended or remembered permission for the requested mode.
func CanTakeoverShare(identity ShareIdentity, control bool) bool {
	if identity.SessionBinding() == "" {
		return false
	}
	trust := openShareTrust(identity, "")
	return trust.allows(control)
}

func (s *shareTrust) remember(control bool) bool {
	if s.id == "" {
		return false
	}
	mode := "view"
	if control {
		mode = "control"
	}
	grant := ShareGrant{s.id, s.controller, s.peer, mode, time.Now().UTC().Format(time.RFC3339Nano)}
	data, err := json.Marshal(grant)
	if err != nil {
		return false
	}
	previous := ""
	if s.current != nil {
		previous = s.current.Created
	}
	if err = writeShareGrant(s.id, previous, grant.Created, data); err != nil {
		return false
	}
	s.current = &grant
	return true
}

func (s *shareTrust) revoked() bool {
	if s.screenApproved {
		return RequireOn(s.screenConfig) != nil
	}
	if s.current == nil {
		return false
	}
	g, err := grantFor(s.id)
	return err != nil || g == nil || *g != *s.current
}
