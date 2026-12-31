// Only visible geometry is saved. Text, DOM markup, file names and image URLs never enter a layout.
export type LayoutShape = "line" | "bubble" | "media" | "panel" | "control";
type Box = { x: number; y: number; w: number; h: number; shape: LayoutShape };
type Frame = { width: number; height: number; boxes: Box[] };
export type ConversationLayout = { page: Frame; transcript: Frame };

export function measureConversation(column: HTMLElement): ConversationLayout | null {
  const page = column.getBoundingClientRect();
  if (!page.width || !page.height || column.closest("[inert]")) return null;
  const lane =
    column.querySelector("[data-pac-transcript-region]")?.getBoundingClientRect() ?? page;
  const frame = (rect: DOMRect): Frame => ({ width: rect.width, height: rect.height, boxes: [] });
  const result = { page: frame(page), transcript: frame(lane) };
  const composer = column.querySelector("[data-chat-composer-stack]")?.getBoundingClientRect();
  const bottom = composer && composer.height ? Math.min(lane.bottom, composer.top) : lane.bottom;

  const seen = new Set<string>();
  function add(rect: DOMRect, shape: LayoutShape, transcript = false) {
    const left = Math.max(rect.left, transcript ? lane.left : page.left);
    const right = Math.min(rect.right, transcript ? lane.right : page.right);
    const top = Math.max(rect.top, transcript ? lane.top : page.top);
    const end = Math.min(rect.bottom, transcript ? bottom : page.bottom);
    if (right - left < 3 || end - top < 3) return;
    const h = shape === "line" ? Math.min(9, (end - top) * 0.58) : end - top;
    const box = {
      x: Math.round(left - page.left),
      y: Math.round(top - page.top + (end - top - h) / 2),
      w: Math.round(right - left),
      h: Math.round(h),
      shape,
    };
    const geometry = [shape, box.x, box.y, box.w, box.h].join(":");
    if (seen.has(geometry)) return;
    seen.add(geometry);
    result.page.boxes.push(box);
    if (transcript)
      result.transcript.boxes.push({
        ...box,
        x: Math.round(left - lane.left),
        y: Math.round(top - lane.top + (end - top - h) / 2),
      });
  }

  function lines(element: Element, transcript = false) {
    // A range around an entire row includes its flex containers and the text twice.
    // Measure only painted text fragments, keeping gaps between separate controls.
    const textNodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let previous: DOMRect | null = null;
    for (let node = textNodes.nextNode(); node; node = textNodes.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const parent = node.parentElement;
      if (parent?.closest("[hidden], .sr-only")) continue;
      // The phone drawer temporarily hides the whole transcript from screen readers.
      // Its painted rows still belong to this visit. Ignore decorative text inside them.
      const hidden = parent?.closest('[aria-hidden="true"]');
      if (
        hidden &&
        !(
          false
        )
      )
        continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width < 2 || rect.height < 2 || rect.bottom <= page.top || rect.top >= page.bottom)
          continue;
        if (
          previous &&
          Math.abs(previous.top - rect.top) <= 2 &&
          rect.left <= previous.right + 6 &&
          rect.right >= previous.left - 6
        ) {
          const left = Math.min(previous.left, rect.left);
          previous = new DOMRect(
            left,
            previous.top,
            Math.max(previous.right, rect.right) - left,
            Math.max(previous.height, rect.height),
          );
        } else {
          if (previous) add(previous, "line", transcript);
          previous = rect;
        }
      }
      if (result.page.boxes.length >= 100) break;
    }
    if (previous) add(previous, "line", transcript);
  }

  for (const label of column.querySelectorAll(
    '[data-chat-header] [data-slot="workspace-breadcrumb-text"], [data-pac-draft-welcome] h1',
  ))
    lines(label);
  if (composer) add(composer, "panel");
  for (const control of column.querySelectorAll(
    "[data-chat-composer-footer] button, [data-pac-draft-context] button",
  ))
    add(control.getBoundingClientRect(), "control");

  for (const row of column.querySelectorAll("[data-timeline-row-kind], [data-thread-now-line]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= lane.top || rect.top >= bottom || result.page.boxes.length >= 100) continue;
    const bubble = row.querySelector("[data-user-message-bubble]");
    if (bubble) add(bubble.getBoundingClientRect(), "bubble", true);
    const blocks = row.querySelectorAll(
      "img, video, pre, table, iframe, [data-pac-media-frame], p, h1, h2, h3, h4, h5, h6, li",
    );
    const before = result.transcript.boxes.length;
    for (const block of blocks) {
      if (result.page.boxes.length >= 100) break;
      if (block.parentElement?.closest("pre, table, [data-pac-media-frame]")) continue;
      const bounds = block.getBoundingClientRect();
      if (bounds.bottom <= lane.top || bounds.top >= bottom) continue;
      if (block.matches("img, video, iframe, [data-pac-media-frame]")) add(bounds, "media", true);
      else if (!bubble && block.matches("pre, table")) add(bounds, "panel", true);
      else if (!bubble && !block.querySelector("img, pre, table, [data-pac-media-frame], p, li"))
        lines(block, true);
    }
    if (!bubble && before === result.transcript.boxes.length && blocks.length === 0) {
      const summary = row.querySelector("summary, button, [data-work-entry-id]") ?? row;
      lines(summary, true);
    }
  }
  return result.page.boxes.length ? result : null;
}
