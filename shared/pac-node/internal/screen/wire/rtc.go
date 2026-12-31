package wire

// RTCTicket is a short-lived, role-bound native grant. Never forward it to a
// renderer, put it on the command line or include its contents in diagnostics.
type RTCTicket struct {
	AppID     string `json:"appId"`
	Room      string `json:"room"`
	UID       string `json:"uid"`
	Peer      string `json:"peer"`
	Token     string `json:"token"`
	Role      string `json:"role"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	FPS       int    `json:"fps"`
	Kbps      int    `json:"kbps"`
	Profile   string `json:"profile"`
	InputOnly bool   `json:"inputOnly,omitempty"`
}

// Never format a credential-bearing struct into a diagnostic message.
func (t RTCTicket) String() string   { return "RTC ticket [redacted]" }
func (t RTCTicket) GoString() string { return t.String() }

func (t RTCTicket) Valid() bool {
	return len(t.AppID) == 24 && t.Room != "" && len(t.Room) <= 128 &&
		t.UID != "" && len(t.UID) <= 128 && t.Peer != "" && len(t.Peer) <= 128 && t.Peer != t.UID &&
		t.Token != "" && len(t.Token) <= 4096 && (t.Role == "publish" || t.Role == "subscribe") &&
		t.Width >= 2 && t.Width <= 4096 && t.Height >= 2 && t.Height <= 4096 && t.FPS >= 1 && t.FPS <= 60 &&
		t.Kbps >= 250 && t.Kbps <= 24000 && (t.Profile == "low" || t.Profile == "game-streaming" || t.Profile == "default")
}

const (
	InputDomain    = "PAC/screen/input/v1"
	MaxInputPacket = 512
)
