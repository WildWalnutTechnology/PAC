// 刻度按索引算，避免极大数字加上很小步长后仍等于原数，导致渲染不结束。
export function chartTicks(min, max, options = {}) {
  const lower = Number.isFinite(options.yMin), upper = Number.isFinite(options.yMax);
  let lo = lower ? options.yMin : Number.isFinite(min) ? min : 0;
  let hi = upper ? options.yMax : Number.isFinite(max) ? max : 0;
  if (lo >= hi) {
    if (upper && !lower) lo = Math.min(0, hi - (Math.abs(hi) || 1));
    else hi = Math.max(0, lo + (Math.abs(lo) || 1));
    if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= lo) return [Math.min(min, 0), Math.max(max, 1)];
  }
  const target = hi / 5 - lo / 5;
  const unit = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * unit).find((v) => Number.isFinite(v) && v >= target);
  if (!step || !Number.isFinite(lo / step) || !Number.isFinite(hi / step)) return [lo, hi];
  const a = Math.floor(lo / step), b = Math.ceil(hi / step);
  const first = a * step, last = b * step;
  const start = lower || !Number.isFinite(first) ? lo : first;
  const end = upper || !Number.isFinite(last) ? hi : last;
  if (start >= end) return [lo, hi];
  const ticks = [start];
  for (let i = 1; i < Math.min(12, b - a); i++) {
    const n = Number(((a + i) * step).toPrecision(12));
    if (n > ticks.at(-1) && n < end && n - start > step * 0.5 && end - n > step * 0.5) ticks.push(n);
  }
  ticks.push(end);
  return ticks;
}

export function chartFraction(value, ticks) {
  const start = ticks[0], end = ticks[ticks.length - 1];
  if (value <= start) return 0;
  if (value >= end) return 1;
  if (!Number.isFinite(value)) return 0;
  return Number.isFinite(end - start) ? (value - start) / (end - start) : (value / 2 - start / 2) / (end / 2 - start / 2);
}

// 散点的位置由两个数值共同决定。仅用成对出现的值取范围，避免无对应点的日期撑开坐标轴。
export function pointDomain(series, bubble) {
  const xs = series[0]?.values ?? [];
  const ys = series.slice(1, bubble ? 2 : undefined);
  const sizes = bubble ? series[2]?.values ?? [] : [];
  const usable = (v, i) => Number.isFinite(v) && Number.isFinite(xs[i]) && (!bubble || Number.isFinite(sizes[i]));
  const x = [], y = [];
  let largest = 0;
  for (const s of ys) s.values.forEach((v, i) => {
    if (!usable(v, i)) return;
    x.push(xs[i]);
    y.push(v);
    if (bubble) largest = Math.max(largest, sizes[i]);
  });
  return { xs, ys, sizes, usable, x, y, largest: largest || 1 };
}

// 散点和气泡无须以零为基线。为边界上的点留出半径，日期序号更不能强行从 1900 年起算。
export function pointTicks(values, options = {}, padding = 0.05, date = false) {
  if (!values.length) return chartTicks(0, 1, options);
  const min = Math.min(...values), max = Math.max(...values);
  const pad = min === max ? date ? 1 : Math.abs(min) * 0.1 || 1 : max * padding - min * padding;
  const lo = Number.isFinite(min - pad) ? min - pad : min;
  const hi = Number.isFinite(max + pad) ? max + pad : max;
  return chartTicks(lo, hi, options);
}

// 分母溢出时先统一缩放，避免两个很大的有限数在百分比图中都被画成 0。
export function chartShares(values, cumulative = false) {
  let total = 0, max = 0;
  for (const v of values) {
    total += Math.abs(v ?? 0);
    max = Math.max(max, Math.abs(v ?? 0));
  }
  const scale = Number.isFinite(total) ? 1 : max;
  if (scale !== 1) total = values.reduce((sum, v) => sum + Math.abs(v ?? 0) / scale, 0);
  let acc = 0;
  return values.map((v) => {
    const value = (v ?? 0) / scale;
    return (cumulative ? acc += value : value) / (total || 1);
  });
}

// 同一轴、同一绘制类型共用一组基线。百分比按正负值的绝对值之和计算，折线不参与柱形堆叠。
export function chartStacks(series, kindOf, mode) {
  const groups = new Map(), layers = new Map();
  for (const s of series) {
    const kind = kindOf(s);
    if (mode === "none" || (kind !== "area" && kind !== "column")) continue;
    const key = (s.axis ?? "left") + kind;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  for (const group of groups.values()) {
    const positive = group[0].values.map(() => 0);
    const negative = [...positive];
    const shares = mode === "percent"
      ? positive.map((_, i) => chartShares(group.map((s) => s.values[i])))
      : null;
    for (const [j, s] of group.entries()) {
      layers.set(s, s.values.map((raw, i) => {
        const value = shares?.[i][j] ?? raw ?? 0;
        const accum = value >= 0 ? positive : negative;
        const base = accum[i];
        accum[i] += value;
        return { base, value, end: accum[i] };
      }));
    }
  }
  return layers;
}

// 数字类别只调整视图，保持源表、系列与标签的对应关系。瀑布和排列图有自己的排列语义。
export function supportsNumericCategories(type) {
  return ["line", "area", "column", "bar", "combo"].includes(type);
}

export function numericCategories(chart, data) {
  const values = data.categoryNumbers;
  if (chart.options?.labelAsText !== false || !values?.length || !supportsNumericCategories(chart.type)) return null;
  const reverse = !!chart.options?.reverse;
  const bars = chart.type === "bar" || chart.type === "column" ||
    (chart.type === "combo" && data.series.some((s) => (s.type ?? "column") === "column"));
  const ticks = pointTicks(values, {}, bars ? 0.12 : 0.04);
  const at = (v) => reverse ? 1 - chartFraction(v, ticks) : chartFraction(v, ticks);
  const order = Array.from({ length: values.length }, (_, i) => i)
    .sort((a, b) => reverse ? values[b] - values[a] : values[a] - values[b]);
  const positions = order.map((i) => at(values[i]));
  let band = 1 / order.length;
  if (bars) {
    // 同一数值有多条记录时并排放置。最窄的相邻间隔决定整张图的柱宽，保留空白间距。
    for (let i = 0; i < positions.length;) {
      let end = i + 1;
      while (end < positions.length && positions[end] === positions[i]) end++;
      const left = i ? positions[i] - positions[i - 1] : positions[i] * 2;
      const right = end < positions.length ? positions[end] - positions[i] : (1 - positions[i]) * 2;
      band = Math.min(band, Math.min(left, right) / (end - i));
      i = end;
    }
    band = Math.max(Number.EPSILON, band);
    for (let i = 0; i < positions.length;) {
      let end = i + 1;
      while (end < positions.length && positions[end] === positions[i]) end++;
      const center = positions[i];
      for (let j = i; j < end; j++) positions[j] = center + band * (j - i - (end - i - 1) / 2);
      i = end;
    }
  }
  const nearest = (fraction) => {
    let left = 0, right = positions.length - 1;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (fraction > (positions[mid] + positions[mid + 1]) / 2) left = mid + 1;
      else right = mid;
    }
    return left;
  };
  return { ticks, order, positions, band, nearest, at };
}
