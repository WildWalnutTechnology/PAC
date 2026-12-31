package main

import (
	"time"

	"github.com/wuzihuang/pac/pac-node/internal/screen"
)

// A picture taken right after the input shows the screen before the app has
// answered, or halfway. The model then needs another round of several seconds.
const (
	// settleQuiet is how long the screen must rest before it counts as finished.
	settleQuiet = 200 * time.Millisecond
	// settleAnswer is how long the app gets to answer at all.
	settleAnswer = 700 * time.Millisecond
	// settleLimit ends the wait on a screen that never rests, such as a video.
	settleLimit = 1500 * time.Millisecond
	settlePoll  = 30 * time.Millisecond
	// settleShare of the screen must change to count. A caret, a spinner and a
	// pressed button are smaller; a menu, a dialog and a new page are larger.
	settleShare = 0.01
)

// settle returns once the screen shows the effect of the last action. before is
// the screen just before that action, pause is what the model wants to wait after it.
func (c *screenCmd) settle(d screen.Display, before screen.Thumbnail, pause time.Duration, result map[string]any) {
	start := c.now()
	if early := pause - 2*settleQuiet; early > 0 {
		c.sys.sleep(early)
	}
	last, moved, answered := before, start, false
	for screen.RequireOn(c.config) == nil {
		next, err := c.sys.thumbnail(d)
		if err != nil {
			// The picture that follows reports the reason.
			if rest := pause - c.now().Sub(start); rest > 0 {
				c.sys.sleep(rest)
			}
			return
		}
		now := c.now()
		if next.Changed(last) >= settleShare {
			moved = now
		}
		last = next
		change := next.Changed(before)
		answered = answered || change >= settleShare
		waited, resting := now.Sub(start), now.Sub(moved) >= settleQuiet
		if waited >= pause && resting && (answered || waited >= settleAnswer) || waited >= max(pause, settleLimit) {
			result["settled"] = resting
			if resting && change == 0 {
				result["unchanged"] = true
			}
			return
		}
		c.sys.sleep(settlePoll)
	}
}
