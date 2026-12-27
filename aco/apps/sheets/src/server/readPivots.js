// 标准工作簿、工作表和透视表三处关系必须指向同一个表内数据源。
// 不执行连接或查询，也不从缓存记录向工作表回填数据。
import { evaluateWorkbook, formatRange, isFormulaCell, parseRef, refName } from "../shared/formula.js";
import { ensurePivotSpace, uid } from "../shared/model.js";
import { computePivot, pivotChanged } from "../shared/pivot.js";
import { eachPresent } from "../shared/rows.js";
import { partLinks, scan } from "./xlsxArchive.js";
import { emptyLabels, excelAgg, excelShow, pivotConfig, pivotRange, signature } from "./pivotConfig.js";

const reverse = (map) => new Map([...map].map(([a, b]) => [b, a]));
const aggOf = reverse(excelAgg), showOf = reverse(excelShow);
const yes = (v) => v === "1" || v === "true";
const no = (v) => v === "0" || v === "false";
const invalid = () => { throw new Error("透视表不匹配"); };

async function cacheSource(zip, path, budget) {
  const headers = [], labels = [];
  let source, origin, items;
  await scan(zip.file(path), (tag, a) => {
    if (tag === "cacheSource") source = a.type;
    if (tag === "worksheetSource") {
      const b = pivotRange(a.ref);
      if (source !== "worksheet" || !b || !a.sheet || a["r:id"] || origin) invalid();
      origin = { sheet: a.sheet, range: formatRange(b), headers, labels };
    }
    if (tag === "cacheField") {
      if (a.formula || !a.name || no(a.databaseField) || headers.length >= 1000) invalid();
      headers.push(a.name);
    }
    if (tag === "sharedItems") {
      if (!headers.length || labels[headers.length - 1] !== undefined) invalid();
      labels[headers.length - 1] = items = [];
    }
    if (items && ["s", "n", "d", "e", "b", "m", "x"].includes(tag)) {
      const value = tag === "m" ? "（空白）" : tag === "s" || tag === "n" ? a.v :
        tag === "b" && ["1", "true"].includes(a.v) ? "TRUE" : tag === "b" && ["0", "false"].includes(a.v) ? "FALSE" : undefined;
      // 同一份缓存只扫描一次。超出预算时仍可核对不依赖该字段成员的报表。
      if (value == null || value.length > 32767 || items.length >= 100000 ||
          --budget.members < 0 || (budget.chars -= value.length) < 0) labels[headers.length - 1] = items = null;
      else items.push(value);
    }
    if (["fieldGroup", "calculatedItems", "calculatedMembers"].includes(tag)) invalid();
  }, (tag) => { if (tag === "sharedItems") items = null; }, null, 32 * 1024 * 1024);
  return origin;
}

function restoreMembers(source, filters, result, resolve, budget) {
  for (const [col, member] of filters) {
    const labels = source.labels[col];
    if (!labels || member.selected >= labels.length) invalid();
    const excluded = labels.filter((_, i) => member.exclude?.has(i) || (member.selected != null && member.selected !== i));
    if (member.exclude && member.exclude.size !== excluded.length || !chargeMembers(budget, excluded)) invalid();
    result[resolve(col)] = excluded;
  }
}

// 多张透视表可能共用同一个大缓存，限制最终写到工作簿的成员总量。
function chargeMembers(budget, labels) {
  if (labels.length > budget.entries) return false;
  const chars = labels.reduce((n, label) => n + label.length, 0);
  if (chars > budget.text) return false;
  budget.text -= chars;
  budget.entries -= labels.length;
  return true;
}

async function tableDefinition(zip, path, caches, getSource, budget) {
  const rows = [], cols = [], pages = [], data = [], fields = [], members = [];
  let table, location, axis;
  const file = zip.file(path);
  if (!file || file._data.uncompressedSize > 8 * 1024 * 1024) return;
  const xml = await file.async("string");
  await scan(xml, (tag, a) => {
    if (tag === "pivotTableDefinition") table = a;
    if (tag === "location") location = a;
    if (tag === "rowFields") axis = rows;
    if (tag === "colFields") axis = cols;
    if (axis && tag === "field") {
      if (axis.length > 1000) invalid();
      axis.push(Number(a.x));
    }
    if (tag === "pivotField") {
      if (fields.length >= 1000 || a.autoShow && yes(a.autoShow)) invalid();
      fields.push(a);
      members.push({ hidden: [], indices: [] });
    }
    if (tag === "item" && members.length && a.x != null) {
      const field = members.at(-1);
      if (field.indices.length > 100000) invalid();
      field.indices.push(Number(a.x));
      if (yes(a.h)) field.hidden.push(Number(a.x));
    }
    if (tag === "dataField") {
      const agg = aggOf.get(a.subtotal || "sum"), show = showOf.get(a.showDataAs || "normal");
      if (data.length >= 1000 || !agg || !show || a.fld == null) invalid();
      data.push({ col: Number(a.fld), agg, show, name: a.name });
    }
    // 活动报表筛选通过缓存成员还原。遇到折叠、动态筛选和 OLAP 则只保留原始结果。
    if (tag === "pageField") {
      if (pages.length > 1000) invalid();
      pages.push({ col: Number(a.fld), item: a.item == null ? null : Number(a.item) });
    }
    if (tag === "filters" || tag === "pivotFilter" || tag === "calculatedItem" || tag === "hierarchies" ||
        (tag === "item" && no(a.sd))) invalid();
  }, (tag) => { if (tag === "rowFields" || tag === "colFields") axis = null; });
  const b = pivotRange(location?.ref);
  const pathOfSource = caches.get(table?.cacheId);
  if (!table || !b || !data.length || !pathOfSource) return;
  const links = [...(await partLinks(zip, path)).values()].filter((l) => l.kind === "pivotCacheDefinition");
  if (links.length !== 1 || links[0].path !== pathOfSource) return;
  const source = await getSource(pathOfSource);
  if (!source || source.headers.length !== fields.length) return;
  const start = pivotRange(source.range).c0;
  const resolve = (x) => {
    if (!Number.isInteger(x) || x < 0 || x >= fields.length) invalid();
    return x + start;
  };
  const vertical = data.length > 1 && (yes(table.dataOnRows) || rows.includes(-2) ||
    (!cols.includes(-2) && Number(location.firstDataCol) === rows.length + 1));
  const dimensions = (indices) => indices.filter((k) => k !== -2).map(resolve);
  const cfg = {
    rows: dimensions(rows), cols: dimensions(cols), values: data.map((v) => ({ ...v, col: resolve(v.col) })),
    filters: Object.fromEntries(pages.map(({ col }) => [resolve(col), []])),
    display: { rowTotal: !no(table.colGrandTotals), colTotal: !no(table.rowGrandTotals), valuesOnRows: vertical },
  };
  if (pages.length === 1) cfg.display.reportFilter = true;
  if (members.some((item) => item.hidden.length) || pages.some((p) => p.item != null)) {
    const filter = new Map();
    members.forEach(({ hidden }, i) => { if (hidden.length) filter.set(i, { exclude: new Set(hidden) }); });
    for (const { col, item } of pages) {
      if (item == null) continue;
      const index = members[col]?.indices[item];
      if (index == null || !Number.isSafeInteger(index)) invalid();
      filter.set(col, { selected: index });
    }
    restoreMembers(source, filter, cfg.filters, resolve, budget);
  }
  if (!cfg.rows.length || cfg.cols.length > 1 || fields.some((f) => f.axis === "axisPage") && !pages.length) return;
  if (Number(location.firstDataCol) !== cfg.rows.length + Number(vertical) || Number(location.firstDataRow) !== 1 + cfg.cols.length) return;
  fields.forEach((f, i) => {
    if (f.sortType === "descending") (cfg.fieldOpts ??= {})[resolve(i)] = { sort: { by: "label", order: "desc" } };
    if ((f.sortType == null || f.sortType === "manual") && (rows.includes(i) || cols.includes(i))) {
      const labels = source.labels[i], indices = members[i].indices;
      if (!labels || indices.length < 2 || indices.length !== labels.length || indices.length > budget.entries) return;
      // 顺序来自字段 item 引用的缓存下标。绝不从输出格倒推成员或回填数据。
      if (!indices.every((j) => Number.isSafeInteger(j) && j >= 0 && j < labels.length)) invalid();
      const order = indices.map((j) => labels[j]);
      if (new Set(order).size !== order.length || !chargeMembers(budget, order)) return;
      (cfg.fieldOpts ??= {})[resolve(i)] = { importedOrder: order };
    }
  });
  return { source, out: formatRange(b), cfg, signature: signature(xml) };
}

// 外部文件可能有本地化的小计名称、两行交叉表标题，或按行排列的多个值。
function nativeLayout(host, def) {
  const { cfg, out } = def;
  const { c0, r0, r1 } = pivotRange(out);
  const at = (c, r) => host.cells[refName(c, r)];
  const disp = cfg.display;
  const n = cfg.values.length;
  const vertical = disp.valuesOnRows;
  if (cfg.cols.length && n === 1) {
    const colName = def.source.headers[cfg.cols[0] - pivotRange(def.source.range).c0];
    disp.columnLabelsBelow = at(c0 + cfg.rows.length, r0) === colName;
  }
  if (vertical) {
    const field = at(c0 + cfg.rows.length, r0 + cfg.cols.length);
    if (typeof field === "string") disp.valueLabel = field;
  }
  if (disp.rowTotal) {
    const label = at(c0, r1 - (vertical ? n - 1 : 0));
    const name = cfg.values[0].name;
    if (typeof label === "string" && vertical && name && label.endsWith(name) && label.length > name.length) {
      disp.totalPrefix = label.slice(0, -name.length);
    } else if (typeof label === "string") disp.totalLabel = label;
  }
  return cfg;
}

// Calc 会把布尔字段的缓存成员编码成数字。只在原列含布尔值且没有同名数字或文本时映射。
function mapBooleanMembers(pivot, values) {
  const fields = new Map();
  for (const col of new Set([...pivot.rows, ...pivot.cols, ...Object.keys(pivot.filters).map(Number)])) {
    const lists = [pivot.fieldOpts?.[col]?.importedOrder, pivot.filters[col]].filter(Boolean);
    if (lists.some((items) => items.includes("0") || items.includes("1"))) fields.set(col, { lists, found: new Set() });
  }
  if (!fields.size) return;
  const area = pivotRange(pivot.source.range);
  eachPresent(values, { ...area, r0: area.r0 + 1 }, (ref, col) => {
    const group = fields.get(col);
    if (!group) return;
    const v = values[ref];
    if (typeof v === "boolean") group.found.add(String(Number(v)));
    else if (v === 0 || v === 1 || v === "0" || v === "1" || v === "TRUE" || v === "FALSE") fields.delete(col);
  });
  for (const { lists, found } of fields.values()) {
    for (const items of lists) for (let i = 0; i < items.length; i++) {
      if (found.has(items[i])) items[i] = items[i] === "1" ? "TRUE" : "FALSE";
    }
  }
}

function canRestore(host, pivot, src, result, native) {
  const area = pivotRange(pivot.out);
  ensurePivotSpace(host, pivot, pivot, src, result.spills[host.name]);
  const firstRow = area.r0 + 1 + pivot.cols.length;
  const firstCol = area.c0 + pivot.rows.length + Number(!!pivot.display?.valuesOnRows);
  eachPresent(host.cells, area, (ref, col, row) => {
    const value = host.cells[ref];
    if (isFormulaCell(value, host.styles[ref])) invalid();
    if (!native) return;
    const rowLabel = col < area.c0 + pivot.rows.length && row >= firstRow;
    const colLabel = pivot.cols.length && row < firstRow && col >= firstCol;
    if (!rowLabel && !colLabel) return;
    if (typeof value === "boolean" || Number.isFinite(value)) pivot.display.typedLabels = true;
    if (emptyLabels.has(value)) pivot.display.emptyLabel = value;
  });
  eachPresent(host.styles, area, (ref) => {
    const style = host.styles[ref];
    if (style.img || style.files || style.link || style.remind) invalid();
  });
  eachPresent(result.spills[host.name] ?? {}, area, invalid);
  const values = { ...result.spills[src.name], ...result.values[src.name] };
  if (native) mapBooleanMembers(pivot, values);
  return !pivotChanged(host, pivot, computePivot(pivot, src, values, pivot.source.headers));
}

function dedicated(host, area) {
  if (host.pivots.length || host.merges.length || host.sparklines.length) return false;
  for (const map of [host.cells, host.styles]) for (const key of Object.keys(map)) {
    const { col, row } = parseRef(key);
    if (col < area.c0 || col > area.c1 || row < area.r0 || row > area.r1) return false;
  }
  return true;
}

export async function restorePivots(zip, sheets, resources, report) {
  const found = [...resources.values()];
  const count = found.reduce((n, r) => n + r.links.filter((l) => l.kind === "pivotTable").length, 0);
  if (!count && !found.some((r) => r.pivots)) return;
  let total = count;
  const rels = await partLinks(zip, "xl/workbook.xml");
  const caches = new Map(), sources = new Map();
  await scan(zip.file("xl/workbook.xml"), (tag, a) => {
    if (tag !== "pivotCache") return;
    const link = rels.get(a["r:id"]);
    if (link?.kind === "pivotCacheDefinition") caches.set(a.cacheId, link.path);
  });
  const budget = { members: 300000, chars: 8000000, entries: 300000, text: 4000000 };
  const getSource = (path) => {
    if (!sources.has(path)) sources.set(path, cacheSource(zip, path, budget));
    return sources.get(path);
  };
  const byName = new Map(sheets.map((s) => [s.name, s]));
  let result, remaining = 256, records = 2000000;
  for (const host of sheets) {
    const resource = resources.get(host.name);
    if (!resource) continue;
    const definitions = [];
    const links = resource.links.filter((l) => l.kind === "pivotTable");
    for (const { path } of links) {
      if (--remaining < 0) break;
      try {
        const def = await tableDefinition(zip, path, caches, getSource, budget);
        if (def) definitions.push(def);
      } catch { /* 不支持的部件仍以单元格保留 */ }
    }
    let saved = [];
    try {
      const entries = JSON.parse(resource.pivots ?? "[]");
      if (Array.isArray(entries)) saved = entries.slice(0, 256);
    } catch { /* 标准表仍可独立识别 */ }
    total += saved.filter((entry) => !entry?.signature && entry?.out).length;
    total += Math.max(0, saved.filter((entry) => entry?.signature).length - links.length);
    for (const item of saved) {
      if (!item?.out || !item.source?.sheet) continue;
      if (item.signature) {
        const def = definitions.find((d) => d.signature === item.signature && d.out === item.out &&
          d.source.sheet === item.source.sheet && d.source.range === item.source.range);
        if (def) def.pac = item;
      } else if (--remaining >= 0) definitions.push({ pac: item, source: item.source, out: item.out });
    }
    for (const def of definitions) {
      try {
        if (host.pivot) break;
        const src = byName.get(def.source.sheet), area = pivotRange(def.out), b = pivotRange(def.source.range);
        if (!src || !area || !b || b.r1 <= b.r0 || (records -= b.r1 - b.r0) < 0) continue;
        const source = { sheet: src.id, range: formatRange(b), headers: def.source.headers };
        result ??= evaluateWorkbook(sheets);
        if (!Array.isArray(source.headers) || source.headers.length !== b.c1 - b.c0 + 1) continue;
        const cfg = pivotConfig(def.pac?.cfg ?? nativeLayout(host, def));
        const pivot = { ...cfg, source, at: refName(area.c0, area.r0), out: formatRange(area) };
        if (!canRestore(host, pivot, src, result, !def.pac)) continue;
        delete source.headers;
        if (def.pac?.dedicated === true && src !== host && definitions.length === 1 && dedicated(host, area)) host.pivot = pivot;
        else host.pivots.push({ ...pivot, id: uid("p") });
      } catch { /* 数据、字段、标签或输出位置不再匹配时不接管该范围。 */ }
    }
  }
  const active = sheets.reduce((n, s) => n + Number(!!s.pivot) + s.pivots.length, 0);
  if (total) report.pivots = { active, snapshot: Math.max(0, total - active) };
}
