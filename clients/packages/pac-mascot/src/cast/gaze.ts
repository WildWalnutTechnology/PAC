/** Lean the cast toward the pointer, measured from the eye line, in percent of the avatar. */
export function pointGaze(svg: HTMLElement, x: number, y: number) {
  const box = svg.getBoundingClientRect();
  const dx = x - box.left - box.width / 2;
  const dy = y - box.top - box.height * 0.45;
  const distance = Math.hypot(dx, dy, box.width * 0.65);
  if (!distance) return;
  svg.style.setProperty("--cast-x", ((0.84 * dx) / distance).toFixed(2) + "%");
  svg.style.setProperty("--cast-y", ((0.5 * dy) / distance).toFixed(2) + "%");
}

export function restGaze(svg: HTMLElement) {
  svg.style.removeProperty("--cast-x");
  svg.style.removeProperty("--cast-y");
}
