/** Preserve the source's manual pin order. Items with no history stay accessible. */
export function phoneDrawerGroups<T>(
  items: readonly T[],
  pinned: (item: T) => boolean,
  lastActivity: (item: T) => number,
) {
  const pins: T[] = [];
  const recent: { item: T; at: number }[] = [];
  const other: T[] = [];
  for (const item of items) {
    if (pinned(item)) {
      pins.push(item);
      continue;
    }
    const at = lastActivity(item);
    if (at > 0) recent.push({ item, at });
    else other.push(item);
  }
  recent.sort((a, b) => b.at - a.at);
  return [
    { key: "pinned" as const, rows: pins },
    { key: "recent" as const, rows: recent.map(({ item }) => item) },
    { key: "other" as const, rows: other },
  ].filter(({ rows }) => rows.length);
}
