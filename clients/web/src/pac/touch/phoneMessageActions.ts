import type { PointerEvent } from "react";

import { isPacProduct } from "../product";

const inline = { "data-phone-inline-controls": "message" };

function release(event: PointerEvent<HTMLDivElement>) {
  if (event.target instanceof Element) {
    event.target.closest("[data-phone-pressed]")?.removeAttribute("data-phone-pressed");
  }
}

// A scrolling WebView can defer :active until touchend. Touch capture stays on
// the original button until the tap ends or the scroller cancels the pointer.
const touch = {
  ...inline,
  onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== "touch" || !event.isPrimary || !(event.target instanceof Element))
      return;
    const button = event.target.closest(
      'button[data-slot="button"]:enabled:not([aria-disabled="true"])',
    );
    if (!button) return;
    button.setAttribute("data-phone-pressed", "");
    // A message action should not move the caret out of an open draft.
    if (button.ownerDocument.activeElement?.closest("[data-chat-composer-form]")) {
      event.preventDefault();
    }
  },
  onPointerUp: release,
  onPointerCancel: release,
  onLostPointerCapture: release,
};

export function phoneMessageActions() {
  if (!isPacProduct()) return;
  return typeof window !== "undefined" && window.__pacFormFactor === "phone" ? touch : inline;
}
