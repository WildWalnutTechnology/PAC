export type WorkLinkVariant = "light" | "ascii" | "align";

export type WorkRoute = {
  id: string;
  y: number;
  ends: number[];
  lo: number;
  hi: number;
  lane: number;
};

function crossings(left: WorkRoute, right: WorkRoute) {
  const within = (route: WorkRoute, y: number) => route.lo - 10 <= y && y <= route.hi + 10;
  let value = Number(within(left, right.y));
  for (const y of left.ends) if (within(right, y)) value++;
  return value;
}

// Moving an insertion point one place only reverses the cost of that pair.
export function assignTracks(routes: WorkRoute[]) {
  const order: WorkRoute[] = [];
  for (const route of routes) {
    let cost = 0;
    let best = 0;
    let at = 0;
    for (const [index, other] of order.entries()) {
      cost += crossings(other, route) - crossings(route, other);
      if (cost < best) {
        at = index + 1;
        best = cost;
      }
    }
    order.splice(at, 0, route);
  }
  let max = 0;
  for (const [index, route] of order.entries()) {
    route.lane = 0;
    for (let j = 0; j < index; j++) {
      const other = order[j]!;
      if (route.lo <= other.hi + 10 && other.lo <= route.hi + 10) {
        route.lane = Math.max(route.lane, other.lane + 1);
      }
    }
    max = Math.max(max, route.lane);
  }
  return max;
}

export function pathFor(row: WorkRoute, x0: number, x1: number, x: number, radius: number) {
  const { y, ends, lo, hi } = row;
  const direction = y === lo ? 1 : y === hi ? -1 : 0;
  const bend = direction
    ? Math.min(radius, Math.abs(y - (direction > 0 ? ends[0]! : ends.at(-1)!)) / 2)
    : 0;
  let path = "M" + x0 + " " + y + "H" + (x - bend);
  if (bend) path += "Q" + x + " " + y + " " + x + " " + (y + direction * bend);
  let top = y === lo ? lo + bend : lo,
    bottom = y === hi ? hi - bend : hi;
  for (const [index, end] of ends.entries()) {
    const up = end === lo && lo < y,
      down = end === hi && hi > y;
    const r = up
      ? Math.min(radius, (Math.min(y, ends[index + 1] ?? y) - lo) / 2)
      : down
        ? Math.min(radius, (hi - Math.max(y, ends[index - 1] ?? y)) / 2)
        : 0;
    if (up) top += r;
    if (down) bottom -= r;
    path += "M" + x + " " + (end + (up ? r : -r));
    if (r) path += "Q" + x + " " + end + " " + (x + r) + " " + end;
    path += "H" + x1;
  }
  if (top < bottom) path += "M" + x + " " + top + "V" + bottom;
  return path;
}

type Pair = { id: string; y: number; first: number; last: number };

// Interleaved sessions can only share a baseline if rows are reordered.
// Choose the largest subset that can be aligned by adding space alone.
export function pairOffsets(pairs: Pair[]) {
  const lengths: number[] = [];
  const previous: number[] = [];
  let best = -1;
  for (const [i, pair] of pairs.entries()) {
    previous[i] = -1;
    lengths[i] = 1;
    for (let j = 0; j < i; j++) {
      if (pairs[j]!.last >= pair.first || pairs[j]!.y >= pair.y || lengths[j]! + 1 <= lengths[i]!)
        continue;
      previous[i] = j;
      lengths[i] = lengths[j]! + 1;
    }
    if (best < 0 || lengths[i]! > lengths[best]!) best = i;
  }
  const chosen: Pair[] = [];
  for (let i = best; i >= 0; i = previous[i]!) chosen.push(pairs[i]!);
  let shift = 0;
  const offsets = new Map<string, number>();
  for (const pair of chosen.reverse()) {
    const delta = (pair.first + pair.last) / 2 - pair.y - shift;
    if (Math.abs(delta) <= 1) continue;
    const amount = Math.round(delta);
    offsets.set(pair.id, amount);
    shift += amount;
  }
  return offsets;
}

/** Spread a source's outgoing ribbons in topic order, within its own row.
 * Their other ends can freely overlap at the center of the same topic bar. */
export function ribbonPort(height: number, count: number, index: number) {
  const span = Math.max(1, Math.min(32, height - 4));
  const pitch = Math.min(16, span / count);
  return {
    slot: (index - (count - 1) / 2) * pitch,
    radius: count === 1 ? Math.min(14, span / 2) : pitch * 0.39,
  };
}

/** Rank the whole snapshot (including offscreen rows). Ties share a layer.
 * Undated connections are still visible, behind every dated connection. */
export function ribbonDepths(times: readonly (number | null)[]) {
  const ordered = [...new Set(times.filter((t): t is number => t !== null && Number.isFinite(t)))];
  ordered.sort((a, b) => b - a);
  return new Map(ordered.map((time, rank) => [time, 0.18 + 0.82 / (1 + rank * 0.65)]));
}

/** Closed cubic contours meet the two vertical ports tangentially. Bow the
 * outside edge further on long diagonals so the middle retains some width. */
export function workRibbon(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  sourceRadius = radius,
  origin = x0,
) {
  const width = x1 - x0;
  const bow =
    Math.sign(y1 - y0) *
    Math.min(width * 0.17, Math.abs(y1 - y0) * 0.12, Math.min(sourceRadius, radius) * 0.9);
  const left = x0 + width * 0.48;
  const right = x1 - width * 0.48;
  return [
    `M${origin} ${y0 - sourceRadius}H${x0}`,
    `C${left + bow} ${y0 - sourceRadius * 0.64} ${right + bow} ${y1 - radius * 0.64} ${x1} ${y1 - radius}`,
    `V${y1 + radius}`,
    `C${right - bow} ${y1 + radius * 0.64} ${left - bow} ${y0 + sourceRadius * 0.64} ${x0} ${y0 + sourceRadius}H${origin}Z`,
  ].join(" ");
}
