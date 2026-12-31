// Package screen 是「屏幕与键鼠」：云电脑的 Agent 看这台设备的屏幕、操作鼠标和键盘。
//
// 坐标只有一种：截图的像素。`screen snapshot` 返回的图宽 W = min(显示器的像素宽, --max-width)，
// 高按比例；`screen input` 用同样的 --display 和 --max-width 把图上的 (x, y) 换成屏幕上的点
// （见 Space）。所以 Agent 在图上看到什么位置，就点什么位置。
//
// 这个包里与系统无关的部分（动作的解析、坐标换算、事件序列、开关、记录的写法）在所有系统上
// 都编译和测试；本机截屏和键鼠事件由 macOS（需要 cgo）或 Windows 的桌面后端处理。
package screen

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"
)

const (
	MaxActions   = 50
	MaxTextRunes = 10000
	MaxWaitMs    = 5000
)

// Action 是 `screen input` 的一步，写法和 Agent 电脑的 pac_computer_input 一样。
//
//	click {x,y,button?,count?,modifiers?}   move {x,y}   drag {x,y,toX,toY,button?}
//	mouse_down / mouse_up {x,y,button?}     scroll {x,y,direction,amount?}
//	type {text}   key {keys:"cmd+space",repeat?}   wait {ms}
type Action struct {
	Type      string   `json:"type"`
	X         *float64 `json:"x,omitempty"`
	Y         *float64 `json:"y,omitempty"`
	ToX       *float64 `json:"toX,omitempty"`
	ToY       *float64 `json:"toY,omitempty"`
	Button    string   `json:"button,omitempty"`
	Count     int      `json:"count,omitempty"`
	Modifiers []string `json:"modifiers,omitempty"`
	Direction string   `json:"direction,omitempty"`
	Amount    int      `json:"amount,omitempty"`
	Text      string   `json:"text,omitempty"`
	Keys      string   `json:"keys,omitempty"`
	Repeat    int      `json:"repeat,omitempty"`
	Ms        int      `json:"ms,omitempty"`
}

// ParseActions 读一个动作数组，或 {"actions":[…]}；多余的字段和不认识的动作都是错。
func ParseActions(data []byte) ([]Action, error) {
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return nil, Errorf(CodeInvalid, "no actions on stdin")
	}
	var actions []Action
	strict := func(v any) error {
		d := json.NewDecoder(bytes.NewReader(data))
		d.DisallowUnknownFields()
		if err := d.Decode(v); err != nil {
			return err
		}
		if d.More() {
			return fmt.Errorf("more than one JSON value")
		}
		return nil
	}
	var err error
	if data[0] == '[' {
		err = strict(&actions)
	} else {
		var wrapped struct {
			Actions []Action `json:"actions"`
		}
		err = strict(&wrapped)
		actions = wrapped.Actions
	}
	if err != nil {
		return nil, Errorf(CodeInvalid, "actions are not valid JSON: %v", err)
	}
	if len(actions) == 0 {
		return nil, Errorf(CodeInvalid, "no actions")
	}
	if len(actions) > MaxActions {
		return nil, Errorf(CodeInvalid, "%d actions; at most %d in one call", len(actions), MaxActions)
	}
	for i := range actions {
		if err := actions[i].validate(); err != nil {
			return nil, Errorf(CodeInvalid, "action %d (%s): %v", i+1, actions[i].Type, err)
		}
	}
	return actions, nil
}

func (a *Action) validate() error {
	needPoint := func() error {
		if a.X == nil || a.Y == nil {
			return fmt.Errorf("x and y are required")
		}
		return nil
	}
	if a.Button == "" {
		a.Button = "left"
	}
	if a.Button != "left" && a.Button != "right" && a.Button != "middle" {
		return fmt.Errorf("button must be left, right or middle")
	}
	for _, m := range a.Modifiers {
		if _, ok := modifierOf(m); !ok {
			return fmt.Errorf("unknown modifier %q", m)
		}
	}
	switch a.Type {
	case "click":
		if a.Count == 0 {
			a.Count = 1
		}
		if a.Count < 1 || a.Count > 3 {
			return fmt.Errorf("count must be 1 to 3")
		}
		return needPoint()
	case "move", "mouse_down", "mouse_up":
		return needPoint()
	case "drag":
		if a.ToX == nil || a.ToY == nil {
			return fmt.Errorf("toX and toY are required")
		}
		return needPoint()
	case "scroll":
		if a.Amount == 0 {
			a.Amount = 5
		}
		if a.Amount < 1 || a.Amount > 30 {
			return fmt.Errorf("amount must be 1 to 30")
		}
		switch a.Direction {
		case "up", "down", "left", "right":
		default:
			return fmt.Errorf("direction must be up, down, left or right")
		}
		return needPoint()
	case "type":
		if a.Text == "" {
			return fmt.Errorf("text is required")
		}
		if !utf8.ValidString(a.Text) {
			return fmt.Errorf("text is not valid UTF-8")
		}
		if utf8.RuneCountInString(a.Text) > MaxTextRunes {
			return fmt.Errorf("text is longer than %d characters", MaxTextRunes)
		}
	case "key":
		if a.Repeat == 0 {
			a.Repeat = 1
		}
		if a.Repeat < 1 || a.Repeat > 50 {
			return fmt.Errorf("repeat must be 1 to 50")
		}
		if _, err := ParseChord(a.Keys); err != nil {
			return err
		}
	case "wait":
		if a.Ms < 0 || a.Ms > MaxWaitMs {
			return fmt.Errorf("ms must be 0 to %d", MaxWaitMs)
		}
	case "":
		return fmt.Errorf("type is required")
	default:
		return fmt.Errorf("unknown type; use click, move, drag, mouse_down, mouse_up, scroll, type, key or wait")
	}
	return nil
}

// Describe 是活动记录里的一行：做了什么、在哪。打的字不记，只记字数。
func Describe(actions []Action) string {
	parts := make([]string, 0, len(actions))
	at := func(a Action) string { return fmt.Sprintf("%.0f,%.0f", *a.X, *a.Y) }
	for _, a := range actions {
		switch a.Type {
		case "click":
			name := "click"
			if a.Button != "left" {
				name = a.Button + " click"
			}
			if a.Count == 2 {
				name = "double " + name
			} else if a.Count == 3 {
				name = "triple " + name
			}
			if len(a.Modifiers) > 0 {
				name = strings.Join(a.Modifiers, "+") + "+" + name
			}
			parts = append(parts, name+" "+at(a))
		case "move", "mouse_down", "mouse_up":
			parts = append(parts, strings.ReplaceAll(a.Type, "_", " ")+" "+at(a))
		case "drag":
			parts = append(parts, fmt.Sprintf("drag %s to %.0f,%.0f", at(a), *a.ToX, *a.ToY))
		case "scroll":
			parts = append(parts, fmt.Sprintf("scroll %s %d at %s", a.Direction, a.Amount, at(a)))
		case "type":
			parts = append(parts, fmt.Sprintf("typed %d characters", utf8.RuneCountInString(a.Text)))
		case "key":
			s := "key " + a.Keys
			if a.Repeat > 1 {
				s += fmt.Sprintf(" x%d", a.Repeat)
			}
			parts = append(parts, s)
		case "wait":
			parts = append(parts, fmt.Sprintf("wait %dms", a.Ms))
		}
	}
	return strings.Join(parts, "; ")
}
