// ExcelJS 不写透视缓存。从经过重算核对的单元格构建标准缓存、记录与表定义，
// Excel 不能等价表达的 PAC 分组、指标和公式仅在可忽略的工作表扩展里保存。
import { pivotLabels, pivotMetric } from "../shared/pivotLabels.js";
import { formatRange, isError, refName } from "../shared/formula.js";
import { comparePivotLabels, computePivot, pivotChanged, pivotFields } from "../shared/pivot.js";
import { pivotHeaderRows, pivotOffsets } from "../shared/pivotLayout.js";
import { isDateFormat, serialToDate } from "../shared/format.js";
import { escapeXml as xml, XML } from "./chartXml.js";
import { addPart, linkPart, REL } from "./xlsxArchive.js";
import { excelAgg, excelShow, pivotConfig, pivotNS, pivotRange, signature } from "./pivotConfig.js";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const type = (kind) => "application/vnd.openxmlformats-officedocument.spreadsheetml." + kind + "+xml";
const list = (tag, items) => items.length ? "<" + tag + ' count="' + items.length + '">' + items.join("") + "</" + tag + ">" : "";
const book = "xl/workbook.xml";

function canWriteNative(cfg, source) {
  const { rows, cols, values, fieldOpts, filters, display } = cfg;
  if (!rows.length || cols.length > 1 || cfg.calc?.length || Object.keys(cfg.conds ?? {}).length ||
      (display?.subtotal && rows.length > 1)) return false;
  const axes = new Set([...rows, ...cols]);
  const page = Object.keys(filters).filter((k) => !axes.has(Number(k)));
  if (page.some((k) => filters[k].length) && (page.length !== 1 || !display?.reportFilter)) return false;
  if (Object.values(fieldOpts ?? {}).some((f) => f.date || f.groups || f.num || f.sort?.by === "value")) return false;
  if (new Set([...rows, ...cols]).size !== rows.length + cols.length) return false;
  if (!values.every((v) => excelAgg.has(v.agg ?? "sum") && excelShow.has(v.show ?? "none"))) return false;
  const names = source.headers.map((s) => s.toLowerCase());
  return names.every((n) => n.trim() && n.length <= 255) && new Set(names).size === names.length;
}

function cacheField(name, items) {
  let string = false, blank = false, date = false, count = 0, other = false, integer = true;
  let min = Infinity, max = -Infinity;
  const members = [];
  for (const { kind, value } of items.values()) {
    if (kind === "m") { blank = true; members.push("<m/>"); continue; }
    if (kind === "n") {
      count++;
      min = Math.min(min, value);
      max = Math.max(max, value);
      if (!Number.isInteger(value)) integer = false;
    } else if (kind === "s") string = true;
    else if (kind === "d") date = true;
    else other = true;
    members.push("<" + kind + ' v="' + xml(value) + '"/>');
  }
  const mixed = [string, !!count, date, other].filter(Boolean).length > 1;
  const flags = [
    !string && 'containsString="0"', blank && 'containsBlank="1"', mixed && 'containsMixedTypes="1"',
    !string && !blank && !other && 'containsSemiMixedTypes="0"', date && 'containsDate="1"',
    date && count + Number(string) + Number(other) === 0 && 'containsNonDate="0"',
    count && 'containsNumber="1"', count && integer && 'containsInteger="1"',
    count && 'minValue="' + min + '" maxValue="' + max + '"',
  ].filter(Boolean).join(" ");
  return '<cacheField name="' + xml(name) + '" numFmtId="' + (date ? 14 : 0) + '"><sharedItems count="' + members.length +
    '" ' + flags + '>' + members.join("") + "</sharedItems></cacheField>";
}

function cacheData(src, source, values, allowance, locale) {
  const b = pivotRange(source.range);
  const size = source.headers.length * (b.r1 - b.r0);
  if (!size || size > allowance.cells) return;
  allowance.cells -= size;
  const items = source.headers.map(() => new Map());
  const records = [];
  for (let r = b.r0 + 1; r <= b.r1; r++) {
    const row = [];
    let nonempty = false;
    for (let c = b.c0; c <= b.c1; c++) {
      const ref = refName(c, r), v = values[ref];
      let kind, value = v;
      if (v == null || v === "") { kind = "m"; value = ""; }
      else if (typeof v === "boolean") { kind = "b"; value = Number(v); }
      else if (Number.isFinite(v)) {
        kind = "n";
        if (isDateFormat(src.styles[ref]?.nf)) {
          const date = serialToDate(v);
          if (!Number.isFinite(date.getTime())) return;
          kind = "d";
          value = date.toISOString().slice(0, 19);
        }
      } else if (typeof v === "string" && !isError(v) && v.length <= 32767) kind = "s";
      else return;
      nonempty ||= kind !== "m";
      const column = items[c - b.c0], key = kind + value;
      if (!column.has(key)) {
        if ((allowance.chars -= key.length) < 0) return;
        column.set(key, { kind, value, index: column.size });
      }
      row.push('<x v="' + column.get(key).index + '"/>');
    }
    if (!nonempty) return; // 普通 Excel 缓存会把完全空白的记录另分一组。
    records.push("<r>" + row.join("") + "</r>");
  }
  const fields = source.headers.map((name, i) => cacheField(name, items[i]));
  const labels = items.map((column) => Array.from(column.values(), ({ kind, value }) =>
    kind === "m" ? pivotLabels(locale).blank : kind === "b" ? (value ? "TRUE" : "FALSE") :
      kind === "s" || kind === "n" ? String(value) : null));
  const numeric = items.map((column) => Uint8Array.from(column.values(), (item) => Number(item.kind === "n")));
  return { fields, records, labels, numeric };
}

async function writeCache(zip, source, data, id) {
  const path = "xl/pivotCache/pivotCacheDefinition" + id + ".xml";
  const records = "xl/pivotCache/pivotCacheRecords" + id + ".xml";
  const link = await linkPart(zip, path, "pivotCacheRecords", records);
  const n = data.records.length;
  await addPart(zip, records, type("pivotCacheRecords"), '<pivotCacheRecords xmlns="' + main +
    '" count="' + n + '">' + data.records.join("") + "</pivotCacheRecords>");
  await addPart(zip, path, type("pivotCacheDefinition"), '<pivotCacheDefinition xmlns="' + main +
    '" xmlns:r="' + REL + '" r:id="' + link + '" createdVersion="3" recordCount="' + n + '">' +
    '<cacheSource type="worksheet"><worksheetSource ref="' + source.range + '" sheet="' + xml(source.sheet) +
    '"/></cacheSource>' + list("cacheFields", data.fields) + "</pivotCacheDefinition>");
  const rel = await linkPart(zip, book, "pivotCacheDefinition", path);
  return { id, path, labels: data.labels, numeric: data.numeric, ref: '<pivotCache cacheId="' + id + '" r:id="' + rel + '"/>' };
}

function tableXml(index, cache, source, cfg, out, host) {
  const { rows, cols, values, display = {} } = cfg;
  const { first, vertical } = pivotOffsets(cfg);
  const start = pivotRange(source.range).c0;
  const field = (x) => '<field x="' + (x - start) + '"/>';
  const rowFields = rows.map(field), colFields = cols.map(field);
  if (values.length > 1) (vertical ? rowFields : colFields).push('<field x="-2"/>');
  const pageFields = [];
  const candidates = Object.keys(cfg.filters).map(Number).filter((col) => !rows.includes(col) && !cols.includes(col));
  let page;
  if (candidates.length === 1 && display.reportFilter) {
    const { c0, r0 } = pivotRange(out);
    const col = candidates[0], index = col - start;
    // 导入的报表筛选必须仍在原位置，不能覆盖透视结果上方的独立单元格。
    if (r0 >= 2 && host.cells[refName(c0, r0 - 2)] === source.headers[index]) {
      page = col;
      let item = "";
      if (cfg.filters[col].length) {
        const hidden = new Set(cfg.filters[col]);
        const labels = cache.labels[index];
        const allowed = labels.filter((label) => !hidden.has(label));
        if (allowed.length !== 1 || !allowed[0] || String(host.cells[refName(c0 + 1, r0 - 2)]) !== allowed[0]) return;
        item = ' item="' + labels.indexOf(allowed[0]) + '"';
      }
      pageFields.push('<pageField fld="' + index + '" hier="-1"' + item + '/>');
    } else if (cfg.filters[col].length) return;
  }
  for (const [col, excluded] of Object.entries(cfg.filters)) {
    if (!excluded.length || +col === page) continue;
    const labels = cache.labels[+col - start];
    if (!labels || labels.includes(null)) return;
    const members = new Set(labels);
    if (excluded.some((label) => !members.has(label)) || members.size <= excluded.length) return;
  }
  const fields = cache.labels.map((labels, i) => {
    const col = start + i;
    const data = values.some((v) => v.col === col) ? ' dataField="1"' : "";
    const row = rows.includes(col);
    const attrs = ' compact="0" outline="0" showAll="0"' + data;
    if (!row && !cols.includes(col) && col !== page) return "<pivotField" + attrs + "/>";
    const field = cfg.fieldOpts?.[col];
    const original = col !== page && !field?.sort && field?.importedOrder?.length;
    const order = original ? "manual" : field?.sort?.order === "desc" ? "descending" : "ascending";
    const excluded = new Set(col === page ? [] : cfg.filters[col]);
    const indices = labels.map((_, j) => j);
    if (original) {
      const rank = new Map(field.importedOrder.map((label, i) => [label, i]));
      const number = (j) => cache.numeric[i][j] ? Number(labels[j]) : null;
      indices.sort((a, b) => (rank.get(labels[a]) ?? rank.size) - (rank.get(labels[b]) ?? rank.size) ||
        comparePivotLabels(labels[a], labels[b], number(a), number(b), pivotLabels(cfg.locale).blank));
    }
    const items = indices.map((j) => '<item x="' + j + '"' + (excluded.has(labels[j]) ? ' h="1"' : "") + "/>");
    return '<pivotField axis="' + (col === page ? "axisPage" : row ? "axisRow" : "axisCol") + '" defaultSubtotal="0" sortType="' + order + '"' +
      attrs + ">" + list("items", items) + "</pivotField>";
  });
  const reserved = new Set(source.headers.map((name) => name.toLowerCase()));
  const dataFields = values.map((v) => {
    const col = v.col - start;
    const agg = v.agg ?? "sum", show = v.show ?? "none";
    const base = (v.name || pivotMetric(cfg.locale, agg, source.headers[col])).slice(0, 240);
    let label = base;
    for (let n = 2; reserved.has(label.toLowerCase()); n++) label = base + " " + n;
    reserved.add(label.toLowerCase());
    const nf = show === "index" ? 2 : show === "none" ? 0 : 10;
    return '<dataField name="' + xml(label) + '" fld="' + col + '" subtotal="' + excelAgg.get(agg) +
      '" showDataAs="' + excelShow.get(show) + '" numFmtId="' + nf + '"/>';
  });
  return '<pivotTableDefinition xmlns="' + main + '" name="PivotTable' + index + '" cacheId="' + cache.id +
    '" dataCaption="' + xml(cfg.display?.valueLabel ?? pivotLabels(cfg.locale).value) + '" compact="0" compactData="0" outline="0" outlineData="0" createdVersion="3" updatedVersion="3"' +
    ' rowGrandTotals="' + Number(display.colTotal !== false) + '" colGrandTotals="' + Number(display.rowTotal !== false) +
    '" dataOnRows="' + Number(vertical) + '">' +
    '<location ref="' + out + '" firstHeaderRow="1" firstDataRow="' + pivotHeaderRows(cfg) + '" firstDataCol="' + first + '"' +
    (pageFields.length ? ' rowPageCount="1" colPageCount="1"' : "") + "/>" +
    list("pivotFields", fields) + list("rowFields", rowFields) + list("colFields", colFields) +
    list("pageFields", pageFields) + list("dataFields", dataFields) +
    '<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>' +
    "</pivotTableDefinition>";
}

export async function writePivots(zip, wb, { sheets, names, values, spills }) {
  const sources = new Map(sheets.map((s) => [s.id, s]));
  const caches = new Map(), refs = [], valueMaps = new Map();
  const allowance = { cells: 300000, chars: 8000000 };
  let index = 0, remaining = 256;
  for (const host of sheets) {
    const pivots = host.pivot ? [host.pivot] : host.pivots ?? [];
    if (!pivots.length) continue;
    const id = wb.getWorksheet(names.get(host.id)).id;
    const parent = "xl/worksheets/sheet" + id + ".xml";
    const entries = [];
    for (const pivot of pivots) {
      const src = sources.get(pivot.source?.sheet);
      const b = pivotRange(pivot.source?.range), area = pivotRange(pivot.out);
      if (!src || !b || !area || !pivot.values?.length || remaining < 1) continue;
      remaining--;
      if (!valueMaps.has(src.id)) valueMaps.set(src.id, { ...spills[src.name], ...values[src.name] });
      const vals = valueMaps.get(src.id);
      let cfg;
      try {
        cfg = pivotConfig(pivot);
        if (pivotChanged(host, pivot, computePivot(pivot, src, vals))) continue;
      } catch { continue; }
      const headers = pivotFields(pivot.source, src, vals, cfg.locale).map((f) => f.name);
      const source = { sheet: names.get(src.id), range: formatRange(b), headers };
      const entry = { cfg, out: formatRange(area), source, dedicated: host.pivot === pivot };
      entries.push(entry);
      if (!canWriteNative(cfg, source)) continue;
      const key = JSON.stringify([src.id, source.range, cfg.locale ?? "zh"]);
      let cache = caches.get(key);
      let data;
      if (!caches.has(key)) {
        data = cacheData(src, source, vals, allowance, cfg.locale);
        if (!data) { caches.set(key, null); continue; }
        cache = { id: refs.length + 1, labels: data.labels, numeric: data.numeric };
      }
      if (!cache) continue;
      const body = tableXml(index + 1, cache, source, cfg, entry.out, host);
      if (!body) continue;
      if (data) {
        cache = await writeCache(zip, source, data, cache.id);
        refs.push(cache.ref);
        caches.set(key, cache);
      }
      const path = "xl/pivotTables/pivotTable" + (++index) + ".xml";
      entry.signature = signature(XML + body);
      await addPart(zip, path, type("pivotTable"), body);
      await linkPart(zip, path, "pivotCacheDefinition", cache.path);
      await linkPart(zip, parent, "pivotTable", path);
    }
    if (entries.length) {
      const json = JSON.stringify(entries);
      if (json.length > 1048576) continue;
      const xmlText = await zip.file(parent).async("string");
      zip.file(parent, xmlText.replace(/mc:Ignorable="([^"]*)"/, (_, namespaces) =>
        'xmlns:pacp="' + pivotNS + '" mc:Ignorable="' + namespaces + ' pacp" pacp:pivots="' + xml(json) + '"'));
    }
  }
  if (!refs.length) return;
  const workbook = await zip.file(book).async("string");
  zip.file(book, workbook.replace(/<(?:extLst\b|\/workbook>)/, (tag) =>
    "<pivotCaches>" + refs.join("") + "</pivotCaches>" + tag));
}
