/**
 * The workspace sidebar's short times, as the design writes them: 刚刚, 12分, 5时, 昨天, 4天, then
 * a date. Hours win over 昨天 within the last day, so 01:00 after a 23:00 row reads 2时.
 */
export type PacRelativeTime =
  | { readonly kind: "now" }
  | { readonly kind: "minutes"; readonly count: number }
  | { readonly kind: "hours"; readonly count: number }
  | { readonly kind: "yesterday" }
  | { readonly kind: "days"; readonly count: number }
  | { readonly kind: "date"; readonly at: Date; readonly sameYear: boolean };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const startOfDay = (ms: number) => {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

export function pacRelativeTime(atMs: number, nowMs: number): PacRelativeTime {
  const elapsed = Math.max(0, nowMs - atMs);
  if (elapsed < MINUTE) return { kind: "now" };
  if (elapsed < HOUR) return { kind: "minutes", count: Math.floor(elapsed / MINUTE) };
  if (elapsed < DAY) return { kind: "hours", count: Math.floor(elapsed / HOUR) };
  const days = Math.round((startOfDay(nowMs) - startOfDay(atMs)) / DAY);
  if (days <= 1) return { kind: "yesterday" };
  if (days < 7) return { kind: "days", count: days };
  const at = new Date(atMs);
  return { kind: "date", at, sameYear: at.getFullYear() === new Date(nowMs).getFullYear() };
}

/** The design writes ⌘ first: ⌘⇧O, where macOS menus write ⇧⌘O. */
export function pacShortcutLabel(label: string | null): string | null {
  if (label === null || !label.includes("\u2318")) return label;
  const modifiers = label.match(/^[\u2303\u2325\u21e7\u2318]+/u)?.[0] ?? "";
  if (!modifiers.includes("\u2318")) return label;
  return `\u2318${modifiers.replace("\u2318", "")}${label.slice(modifiers.length)}`;
}
