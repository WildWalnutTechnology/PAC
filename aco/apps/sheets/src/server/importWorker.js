// 使用独立堆解析上传内容。错误只返回可操作的原因，不透传第三方解析器的内部异常。
import { parentPort, workerData } from "node:worker_threads";
import { VersionedStore } from "@t3tools/pac-app-sdk";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { evaluateWorkbook, imageFromValue, parseRef, refName } from "../shared/formula.js";
import { conditionAreas, filterHiddenRows } from "../shared/model.js";
import { createCondStyleLookup } from "../shared/condition.js";
import { formatValue } from "../shared/format.js";
import { areaTest } from "../shared/rangeIndex.js";
import { decodeText } from "../shared/textImport.js";
import { writeNewBook } from "./workbooks.js";
import { indexRecord } from "./workbookIndex.js";

async function readWorkbook(data, format, title, options, report) {
  if (!data.length) throw new RangeError("文件为空，请选择有内容的表格");
  if (format === "ods" || format === "numbers") {
    const { readPortable } = await import("./portableBook.js");
    return readPortable(data, format, report);
  }
  if (format === "xls") {
    if (data.length < 512 || data.subarray(0, 8).toString("hex") !== "d0cf11e0a1b11ae1") {
      throw new RangeError("文件不是 Excel 97–2003 工作簿，请用原软件另存为 .xlsx 后导入");
    }
    const { fromBinaryBook } = await import("./legacyXls.js");
    return fromBinaryBook(data);
  }
  if (format === "xlsx" || format === "xlsm") {
    if (data.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1") {
      throw new RangeError("工作簿可能已加密或扩展名不匹配，请另存为未加密的 .xlsx 后导入");
    }
    const { fromXlsx } = await import("./io.js");
    return fromXlsx(data, report);
  }
  const { fromCsv } = await import("./io.js");
  const { text } = decodeText(data, options.encoding);
  return fromCsv(text, title, format === "tsv" ? "\t" : undefined, options);
}

// 只读预览的公式在隔离环境求值。先保留实际有内容和格式的格子，再覆盖规则内的空白区域。
// 大面积的空白规则不能让一个很小的文件生成上亿条预览数据。
function previewAppearance(sheet, cells, evaluate, budget) {
  const formulas = sheet.condFormats.filter((f) => f.rule.kind === "formula");
  if (!formulas.length) return;
  const areas = formulas.flatMap((f) => conditionAreas(f.range));
  const contains = areaTest(areas);
  const lookup = createCondStyleLookup(sheet, cells, evaluate);
  const styles = Object.create(null);
  const content = new Set([...Object.keys(cells), ...Object.keys(sheet.styles)]);
  for (const ref of content) {
    const { col, row } = parseRef(ref);
    if (contains(col, row) && lookup(ref)) styles[ref] = lookup(ref);
  }
  scan: for (const b of areas) {
    for (let r = b.r0; r <= Math.min(b.r1, sheet.rows - 1); r++) {
      for (let c = b.c0; c <= Math.min(b.c1, sheet.cols - 1); c++) {
        if (budget.remaining <= 0) break scan;
        budget.remaining--;
        const ref = refName(c, r);
        if (!content.has(ref) && lookup(ref)) styles[ref] = lookup(ref);
      }
    }
  }
  return styles;
}

function preview(sheets) {
  const large = () => { throw new RangeError("文件内容较多，无法直接预览。可以转为表格后查看"); };
  let count = 0;
  for (const sheet of sheets) {
    count += Object.keys(sheet.cells).length + Object.keys(sheet.styles).length;
    if (count > 60000 || sheets.length > 50) large();
  }
  // 不为附件请求网络函数、跨工作簿数据或外部图片，也不在浏览器里执行附件里的公式。
  let evaluate;
  const { values, spills } = evaluateWorkbook(sheets, { onRules: (reader) => { evaluate = reader; } });
  const results = Object.create(null), appearance = Object.create(null);
  const budget = { remaining: 60000 };
  for (const sheet of sheets) {
    const cells = { ...spills[sheet.name], ...values[sheet.name] };
    count += Object.keys(spills[sheet.name] ?? {}).length;
    if (count > 60000) large();
    const styles = previewAppearance(sheet, cells, evaluate, budget);
    if (styles) {
      appearance[sheet.id] = styles;
      if (Object.values(sheet.filter?.criteria ?? {}).some((crit) => crit.color?.conditional)) {
        // 预览不执行文件中的公式，网格和查找都使用同一次计算得到的筛选结果。
        const hidden = filterHiddenRows(sheet, cells, (v, ref) => formatValue(v, sheet.styles[ref]?.nf), evaluate);
        sheet.hiddenRows = [...new Set([...sheet.hiddenRows, ...hidden])];
        sheet.filter = { ...sheet.filter, criteria: {} };
      }
    }
    for (const ref of Object.keys(cells)) if (imageFromValue(cells[ref])) cells[ref] = "[图片]";
    results[sheet.id] = cells;
  }
  const data = { sheets, results, ...(Object.keys(appearance).length ? { appearance } : {}) };
  if (Buffer.byteLength(JSON.stringify(data)) > 8 * 1024 * 1024) large();
  return data;
}

const { bytes, format, target, options, title } = workerData;
let writing = false;
try {
  const report = {};
  const sheets = await readWorkbook(Buffer.from(bytes), format, title.slice(0, 31), options, report);
  const { active, snapshot } = report.pivots ?? {};
  const note = [
    active && active + " 张透视表可刷新",
    snapshot && snapshot + " 张透视表仅保留结果",
    report.macros && "不导入宏",
    report.unsupportedNames && report.unsupportedNames + " 个名称无法作为固定区域读取",
  ].filter(Boolean).join("，");
  const info = note ? { conversionNote: note } : {};
  if (sheets.some((sheet) => sheet.rows > MAX_ROWS || sheet.cols > MAX_COLS)) {
    throw new RangeError("数据超过单张工作表的 " + MAX_ROWS + " 行或 " + MAX_COLS + " 列，请拆分文件后导入");
  }
  if (target) {
    parentPort.postMessage({ ready: true });
    await new Promise((resolve) => parentPort.once("message", resolve));
    writing = true;
    const doc = await writeNewBook(new VersionedStore(target.dir), target.id, title, target.visitor, sheets);
    parentPort.postMessage({ receipt: { ...indexRecord(doc), ...info } });
  } else {
    parentPort.postMessage({ receipt: { ...preview(sheets), ...info } });
  }
} catch (error) {
  const failure = error instanceof RangeError && /^(?:文件|工作簿|数据)/.test(error.message) ? error.message
    : /password|encrypt/i.test(error.message) ? "无法读取加密工作簿，请另存为未加密的文件后导入"
    : /图片.*(?:上限|过多)|部件过大/.test(error.message) ? "表格内容或内嵌图片过大，请压缩图片或拆分工作簿后导入"
    : "无法读取这个文件，请检查文件是否损坏、加密或与扩展名不符";
  parentPort.postMessage({ failure, writeFailed: writing });
}
