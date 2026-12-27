// 分组字段用负数标识。非负数仍是源表的绝对列号，旧表直接在原列上分组的设置继续生效。
export const DATE_GROUPS = { year: "年", quarter: "季度", yearMonth: "年月", month: "月", day: "日" };

export function pivotColumn(pivot, col) {
  return col < 0 ? pivot.fieldOpts?.[col]?.sourceCol : col;
}

export function groupFields(pivot) {
  return Object.entries(pivot.fieldOpts ?? {})
    .filter(([key]) => Number(key) < 0)
    .map(([key, field]) => ({ col: Number(key), name: field.name, sourceCol: field.sourceCol }));
}

function bad(message) {
  throw Object.assign(new Error(message), { status: 400, code: "bad_request" });
}

// 普通分组保留明细，日期和数值区间替换原字段。原列可以再次拖入，创建其他粒度的分组。
export function withPivotGroup(pivot, col, options) {
  const axis = pivot.rows.includes(col) ? "rows" : "cols";
  if (!pivot[axis].includes(col)) bad("请先把字段添加到行或列");
  const fieldOpts = { ...pivot.fieldOpts };
  let id = col;
  const sourceCol = pivotColumn(pivot, col);
  const fields = [...pivot[axis]];
  if (col >= 0) {
    const prior = options.groups && fields.find((key) => key < 0 && fieldOpts[key]?.sourceCol === col && fieldOpts[key]?.groups);
    id = prior || -1;
    if (!prior) {
      while (fieldOpts[id]) id--;
      fields.splice(fields.indexOf(col), options.groups ? 0 : 1, id);
    }
    const legacy = fieldOpts[col];
    if (legacy?.date || legacy?.num || legacy?.groups) {
      if (legacy.sort) fieldOpts[col] = { sort: legacy.sort };
      else delete fieldOpts[col];
    }
  }
  const previous = fieldOpts[id] ?? pivot.fieldOpts?.[col];
  const filters = { ...pivot.filters };
  if (id !== col && (previous?.date || previous?.num || previous?.groups) && filters[col] && !fieldOpts[id]) {
    filters[id] = filters[col];
    delete filters[col];
  }
  if (filters[id]?.length) {
    // 只改组名时快速筛选跟随原有分组，改区间和日期粒度时旧标签不再适用。
    if (options.groups && previous?.groups) {
      const updated = new Map(options.groups.map((g) => [g.id ?? g.name, g.name]));
      const renamed = new Map(previous.groups.map((g, i) => [g.name, updated.get(g.id ?? "group_" + i) ?? updated.get(g.name)]));
      filters[id] = filters[id].map((name) => renamed.has(name) ? renamed.get(name) : name).filter((v) => v != null);
    } else if (options.date !== previous?.date || JSON.stringify(options.num) !== JSON.stringify(previous?.num)) filters[id] = [];
  }
  fieldOpts[id] = { ...options, sourceCol, sort: previous?.sort };
  return { ...pivot, [axis]: fields, fieldOpts, filters };
}

export function clearPivotGroup(pivot, col, restore = true) {
  const fieldOpts = { ...pivot.fieldOpts };
  const option = fieldOpts[col];
  if (!option) return pivot;
  delete fieldOpts[col];
  if (col >= 0) {
    if (option.sort) fieldOpts[col] = { sort: option.sort };
    return { ...pivot, fieldOpts };
  }
  const filters = { ...pivot.filters }, conds = { ...pivot.conds };
  delete filters[col];
  delete conds[col];
  const raw = option.sourceCol;
  const replace = restore && !pivot.rows.includes(raw) && !pivot.cols.includes(raw);
  const remove = (axis) => replace ? axis.map((key) => key === col ? raw : key) : axis.filter((key) => key !== col);
  return { ...pivot, rows: remove(pivot.rows), cols: remove(pivot.cols), fieldOpts, filters, conds };
}

export function validatePivotGroups(pivot, sourceColumn) {
  const names = new Set();
  let remaining = 300000;
  for (const [key, field] of Object.entries(pivot.fieldOpts ?? {})) {
    if (!field || typeof field !== "object") bad("透视字段设置不正确");
    const order = field.importedOrder;
    if (order != null && (!Array.isArray(order) || order.length > 100000 || (remaining -= order.length) < 0 ||
        !order.every((label) => typeof label === "string" && label.length <= 32767) || new Set(order).size !== order.length))
      bad("透视字段的原表顺序不正确");
    const derived = Number(key) < 0;
    if (derived) {
      if (!/^-[1-9]\d*$/.test(key) || !Number.isSafeInteger(+key) || !sourceColumn(field.sourceCol)) bad("分组字段超出数据源范围");
      if (typeof field.name !== "string" || !field.name.trim() || names.has(field.name)) bad("分组字段名称不能为空或重复");
      names.add(field.name);
      if ([field.num, field.date, field.groups].filter(Boolean).length !== 1) bad("请选择一种分组方式");
    }
    if (field.date && !Object.hasOwn(DATE_GROUPS, field.date)) bad("日期分组不正确");
    if (field.num) {
      const { start = 0, end, step = 10 } = field.num;
      if (!Number.isFinite(start) || !Number.isFinite(step) || step <= 0 || !Number.isFinite(start + step) || start + step === start) bad("请填写有效的起点和正步长");
      if (end != null && (!Number.isFinite(end) || end <= start)) bad("数值分组的终点应大于起点");
    }
    if (!field.groups) continue;
    if (!Array.isArray(field.groups) || derived && !field.groups.length) bad("请至少设置一个分组");
    const used = new Set(), labels = new Set();
    for (const group of field.groups) {
      if (typeof group?.name !== "string" || !group.name.trim() || !Array.isArray(group.items) || !group.items.length) bad("每个分组都需要名称和元素");
      if (derived && labels.has(group.name)) bad("分组名称不能重复");
      labels.add(group.name);
      for (const label of group.items) {
        if (typeof label !== "string" || derived && used.has(label)) bad("同一元素只能属于一个分组");
        used.add(label);
      }
    }
  }
}

// 例如 0.3 / 0.1 的浮点值略小于 3，临近边界时按实际输入的小数处理。
export function groupInterval(value, num, bounded) {
  const { start = 0, step = 10, end } = num;
  if (bounded && value < start) return { label: "<" + start, sort: -Infinity };
  if (end != null && value >= end) return { label: "≥" + end, sort: end };
  const n = (value - start) / step;
  if (!Number.isFinite(n)) bad("数值分组跨度过大，请增大步长");
  const index = Math.floor(n + Math.min(1e-7, Math.max(1, Math.abs(n)) * Number.EPSILON * 4));
  const lo = start + index * step;
  const hi = Math.min(start + (index + 1) * step, end ?? Infinity);
  const number = (x) => +x.toPrecision(15);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || number(lo) === number(hi)) bad("数值区间无法区分，请增大步长");
  return { label: number(lo) + "-" + number(hi), sort: lo };
}
