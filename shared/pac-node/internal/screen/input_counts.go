package screen

// InputCounts is how many input events have entered macOS so far. Posted events
// count too. A batch that knows what it has sent can tell a person's events apart.
type InputCounts struct{ Moves, Buttons, Keys, Scrolls uint32 }

// Add counts what Post(e) adds.
func (c *InputCounts) Add(e Event) {
	switch e.Kind {
	case "mouse_move", "mouse_drag":
		c.Moves++
	case "mouse_down", "mouse_up":
		c.Buttons++
	case "key_down", "key_up":
		c.Keys++
	case "text":
		c.Keys += 2
	case "scroll":
		c.Scrolls++
	}
}

// Exceeds says whether more events have arrived since base than were posted.
func (c InputCounts) Exceeds(base, posted InputCounts) bool {
	return c.Moves-base.Moves > posted.Moves || c.Buttons-base.Buttons > posted.Buttons ||
		c.Keys-base.Keys > posted.Keys || c.Scrolls-base.Scrolls > posted.Scrolls
}
