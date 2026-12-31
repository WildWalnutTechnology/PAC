import { scrollThumb, type scrollAxis } from "./scrollGeometry";

type Axis = ReturnType<typeof scrollAxis>;

/** WebKit's overlay indicator cannot paint the Paper gradient. Keep the
 * replacement out of both the content mask and React's virtual list. */
export function measureTouchThumbs(
  viewport: HTMLElement,
  x: Axis,
  y: Axis,
  rtl: boolean,
  top: number,
  bottom: number,
) {
  const rect = viewport.getBoundingClientRect();
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const left = rect.left + viewport.clientLeft;
  const start = rect.top + viewport.clientTop;
  const horizontal = scrollThumb(width - (y.range ? 6 : 0), x);
  const vertical = scrollThumb(height - top - bottom - (x.range ? 6 : 0), y);
  return {
    x: horizontal && {
      x: left + horizontal.offset + (rtl && vertical ? 6 : 0),
      y: start + height - 5,
      length: horizontal.length,
    },
    y: vertical && {
      x: left + (rtl ? 1 : width - 5),
      y: start + top + vertical.offset,
      length: vertical.length,
    },
  };
}

export function touchIndicators() {
  const visible = new Map<HTMLElement, HTMLElement>();
  function remove(viewport: HTMLElement) {
    visible.get(viewport)?.remove();
    visible.delete(viewport);
  }
  function fade(viewport: HTMLElement) {
    const group = visible.get(viewport);
    if (!group) return;
    if (
      matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !group.hasAttribute("data-hint")
    ) {
      remove(viewport);
      return;
    }
    group.toggleAttribute("data-idle", true);
  }
  function draw(
    viewport: HTMLElement,
    thumbs: ReturnType<typeof measureTouchThumbs> | undefined,
    hint: boolean,
  ) {
    if (!thumbs) {
      remove(viewport);
      return;
    }
    let group = visible.get(viewport);
    if (!group) {
      group = document.createElement("div");
      group.setAttribute("aria-hidden", "true");
      group.dataset.pacScrollIndicator = "";
      for (const axis of ["x", "y"]) {
        const thumb = document.createElement("i");
        thumb.dataset.pacScrollThumb = axis;
        group.append(thumb);
      }
      group.addEventListener("transitionend", () => {
        if (group?.matches("[data-idle]:not([data-hint])") && visible.get(viewport) === group)
          remove(viewport);
      });
      document.body.append(group);
      visible.set(viewport, group);
    }
    group.toggleAttribute("data-hint", hint);
    group.toggleAttribute("data-idle", !viewport.hasAttribute("data-pac-scrolling"));
    for (const [index, axis] of (["x", "y"] as const).entries()) {
      const thumb = group.children[index] as HTMLElement;
      const bounds = thumbs[axis];
      thumb.toggleAttribute("hidden", !bounds);
      if (!bounds) continue;
      const size = axis === "x" ? "width" : "height";
      const length = bounds.length + "px";
      if (thumb.style[size] !== length) thumb.style[size] = length;
      thumb.style.transform = `translate3d(${Math.round(bounds.x)}px,${Math.round(bounds.y)}px,0)`;
    }
  }
  return { visible, draw, fade, remove };
}
