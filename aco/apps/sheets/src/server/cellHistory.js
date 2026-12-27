import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseRange, parseRef, refName } from "../shared/formula.js";
import { sheetById } from "../shared/model.js";
import { eachPresent, movedBounds } from "../shared/rows.js";
import { matchesHeader } from "./commentFiles.js";
import { MAX_COLS, MAX_ROWS } from "../shared/gridLimits.js";
import { layoutRecords, mapRef } from "./cellLayout.js";

const LOG_LIMIT = 8 * 1024 * 1024;
const IMAGE_LIMIT = 64 * 1024 * 1024;
const IMAGE_ID = /^[0-9a-f]{64}\.(png|jpeg|gif|webp|bmp)$/;
const updates = new Set(["setCells", "setStyle", "clear", "moveRange", "sort", "dedupe", "deleteCells", "insertCells"]);
const validBook = (id) => /^[a-z0-9_-]{1,128}$/i.test(id);

// 仅适用于整批 setCells。读取首次写入之前的值和样式，供下面的 touched 按同一组地址核对。
export function priorCells(doc, ops) {
  const before = { ...doc, sheets: doc.sheets.map(({ id, name }) => ({ id, name, cells: {}, styles: {} })) };
  for (const op of ops) {
    const sheet = sheetById(doc, op.sheet);
    const saved = sheetById(before, sheet.id);
    for (const fields of [op.cells, op.styles]) {
      for (const ref of Object.keys(fields ?? {})) {
        const { col, row } = parseRef(ref);
        const key = refName(col, row);
        if (sheet.cells[key] !== undefined) saved.cells[key] = sheet.cells[key];
        if (sheet.styles[key] !== undefined) saved.styles[key] = sheet.styles[key];
      }
    }
  }
  return before;
}

function candidates(sheet, visit, bounds) {
  if (!sheet) return;
  for (const cells of [sheet.cells, sheet.styles]) {
    if (bounds) eachPresent(cells, bounds, visit);
    else for (const ref of Object.keys(cells)) visit(ref);
  }
}

// 只比较本批次涉及的地址。移动整行列时以当前坐标为准，找到移动前同一格的原内容。
function touched(before, after, ops, layouts) {
  const sheets = new Map();
  const collect = (b) => {
    let result = sheets.get(b.id);
    if (!result) {
      const a = before.sheets.find((s) => s.id === b.id);
      result = { a, b, refs: new Set(), steps: layouts.get(b.id)?.steps.filter((s) => !s.identity) };
      sheets.set(b.id, result);
    }
    return result;
  };
  const all = (s) => {
    if (s.all) return;
    s.all = true;
    candidates(s.a, (ref) => {
      const dest = mapRef(ref, s.steps, false).ref;
      if (dest) s.refs.add(dest);
    });
    candidates(s.b, (ref) => s.refs.add(ref));
  };
  for (const [seq, op] of ops.entries()) {
    if (op.type === "restoreWorkbook" || op.type === "restoreSheet") {
      for (const b of after.sheets) {
        if (op.type === "restoreSheet" && op.data.id !== b.id) continue;
        const s = collect(b);
        if (!s.a || s.steps?.length) continue;
        all(s);
      }
      continue;
    }
    if (!updates.has(op.type)) continue;
    if (op.type === "setStyle" && !["files", "link", "img", "_clear"].some((k) => k in (op.patch ?? {}))) continue;
    let b;
    try { b = sheetById(after, op.sheet); } catch { continue; }
    const s = collect(b);
    const { a, steps, refs } = s;
    if (s.all) continue;
    const range = (bounds) => {
      for (const sheet of [a, b]) candidates(sheet, (ref) => refs.add(ref), bounds);
    };
    if (op.type === "setCells") {
      for (const fields of [op.cells, op.styles]) for (const ref of Object.keys(fields ?? {})) {
        const { col, row } = parseRef(ref);
        const dest = mapRef(refName(col, row), steps, false, seq).ref;
        if (dest) refs.add(dest);
      }
    } else if (steps?.length || !a) {
      all(s);
    } else if (op.type === "moveRange") {
      const from = parseRange(op.from);
      range(from);
      range(movedBounds(from, op.toCol, op.toRow));
    } else if (op.type === "deleteCells" || op.type === "insertCells") {
      const area = parseRange(op.range);
      if (op.shift === "up" || op.shift === "down") area.r1 = Math.max(a.rows, b.rows) - 1;
      else area.c1 = Math.max(a.cols, b.cols) - 1;
      range(area);
    } else {
      for (const text of op.ranges ?? [op.range]) range(parseRange(text));
    }
  }
  return sheets.values();
}

function pivotInsertions(before, after) {
  const entries = [];
  for (const sheet of after.sheets) {
    const prev = before.sheets.find((s) => s.id === sheet.id);
    const insert = (pivot) => {
      if (!pivot?.out) return;
      const { c0, r0 } = parseRange(pivot.out);
      entries.push({ kind: "pivot", sheet: sheet.id, ref: refName(c0, r0) });
    };
    if (!prev?.pivot) insert(sheet.pivot);
    for (const pivot of sheet.pivots ?? []) {
      if (!prev?.pivots?.some((p) => p.id === pivot.id)) insert(pivot);
    }
  }
  return entries;
}

function imageRecord(src, pending) {
  if (pending.has(src)) return pending.get(src).name;
  const m = /^data:image\/(png|jpe?g|gif|bmp|webp);base64,/i.exec(src);
  if (!m || src.length > 28 * 1024 * 1024) return null;
  const ext = m[1].toLowerCase().replace(/^jpg$/, "jpeg");
  const bytes = Buffer.from(src.slice(m[0].length), "base64");
  if (bytes.length < 12 || bytes.length > 20 * 1024 * 1024 || !matchesHeader("image/" + ext, bytes)) return null;
  const name = createHash("sha256").update(bytes).digest("hex") + "." + ext;
  pending.set(src, { name, bytes });
  return name;
}

function details(style, images) {
  if (!style) return;
  const info = {};
  if (style.nf) info.nf = style.nf;
  if (style.quotePrefix) info.quotePrefix = true;
  if (typeof style.link === "string" && style.link) info.link = style.link;
  if (typeof style.img === "string" && style.img) info.image = imageRecord(style.img, images);
  if (Array.isArray(style.files) && style.files.length) {
    info.files = style.files.filter((f) => typeof f?.id === "string" && /^f[a-z0-9]+$/.test(f.id) &&
      typeof f.name === "string" && Number.isSafeInteger(f.size) && typeof f.type === "string")
      .map(({ id, name, size, type }) => ({ id, name, size, type }));
  }
  return Object.keys(info).length ? info : undefined;
}

function records(before, after, ops, stamp, layouts) {
  const images = new Map();
  const lines = [];
  let first = 0, size = 0;
  const add = (entry) => {
    const line = JSON.stringify({ ...entry, ...stamp }) + "\n";
    const bytes = Buffer.byteLength(line);
    if (bytes > LOG_LIMIT) return;
    lines.push({ line, bytes });
    size += bytes;
    while (size > LOG_LIMIT || lines.length - first > 20000) {
      size -= lines[first].bytes;
      lines[first++] = null;
    }
  };
  for (const entry of layouts.values()) add(entry);
  if (ops.some((op) => op.type === "pivot")) {
    for (const entry of pivotInsertions(before, after)) add(entry);
  }
  for (const { a, b, refs, steps } of touched(before, after, ops, layouts)) {
    for (const ref of refs) {
      const from = a && mapRef(ref, steps, true).ref;
      if (steps?.length && !from && steps.some((step) => step.recovered)) continue;
      const x = from ? a.cells[from] ?? null : null, y = b.cells[ref] ?? null;
      const old = from && a.styles[from], fresh = b.styles[ref];
      if (x === y && old?.img === fresh?.img && old?.link === fresh?.link &&
          JSON.stringify(old?.files) === JSON.stringify(fresh?.files)) continue;
      add({ sheet: b.id, ref, before: x, after: y,
        beforeInfo: details(old, images), afterInfo: details(fresh, images) });
    }
  }
  return { images, truncated: first > 0, text: lines.slice(first).map((v) => v.line).join("") };
}

async function replaceLog(file, text) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, text);
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function readLines(file) {
  try {
    return (await readFile(file, "utf8")).trimEnd().split("\n");
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}

async function compact(file, dir) {
  const lines = (await readFile(file, "utf8")).trimEnd().split("\n");
  const keep = new Set();
  let total = 0, bytes = 0, first = lines.length;
  for (let i = lines.length - 1; i >= 0 && i >= lines.length - 20000; i--) {
    bytes += Buffer.byteLength(lines[i]) + 1;
    if (bytes > LOG_LIMIT) break;
    let record;
    try { record = JSON.parse(lines[i]); } catch { continue; }
    const additions = new Set();
    for (const info of [record.beforeInfo, record.afterInfo]) {
      if (info?.image && IMAGE_ID.test(info.image) && !keep.has(info.image)) additions.add(info.image);
    }
    for (const image of additions) total += (await stat(join(dir, image)).catch(() => null))?.size ?? 0;
    if (total > IMAGE_LIMIT) break;
    for (const image of additions) keep.add(image);
    first = i;
  }
  if (first > 0) await replaceLog(file, lines.slice(first).join("\n") + "\n");
  for (const name of await readdir(dir).catch(() => [])) {
    if (IMAGE_ID.test(name) && !keep.has(name)) await rm(join(dir, name), { force: true });
  }
}

export async function logCells(root, before, after, ops, visitor, moves = new Map(), restoredVersion) {
  if (!before || !validBook(after.id)) return;
  const file = join(root, after.id + ".jsonl");
  const dir = join(root, after.id);
  const stamp = { version: after.version, at: after.updatedAt ?? new Date().toISOString(), by: visitor?.label ?? "我" };
  if (restoredVersion !== undefined) {
    await replaceLog(file, JSON.stringify({ kind: "restore", restoredVersion, ...stamp }) + "\n");
    await rm(dir, { recursive: true, force: true });
    return;
  }
  const previous = ops.some((op) => op.type === "restoreWorkbook") ? await readLines(file) : [];
  const layouts = layoutRecords(before, after, moves, ops, previous);
  const { images, text, truncated } = records(before, after, ops, stamp, layouts);
  if (!text) return;
  if (images.size) {
    await mkdir(dir, { recursive: true });
    for (const { bytes, name } of images.values()) {
      const path = join(dir, name);
      if ((await stat(path).catch(() => null))?.size !== bytes.length) await writeFile(path, bytes);
    }
  }
  if (truncated) await replaceLog(file, text);
  else await appendFile(file, text);
  if (truncated || images.size || (await stat(file)).size > LOG_LIMIT) await compact(file, dir);
}

export async function cellHistory(root, id, sheetId, ref) {
  if (!validBook(id)) return [];
  try {
    const { col, row } = parseRef(ref);
    if (col >= MAX_COLS || row >= MAX_ROWS) return [];
    ref = refName(col, row);
  } catch { return []; }
  const lines = await readLines(join(root, id + ".jsonl"));
  const out = [];
  let current = ref;
  let needle = JSON.stringify(current);
  for (let i = lines.length - 1; i >= 0 && out.length < 500; i--) {
    const line = lines[i];
    if (!line.startsWith('{"kind":') && !line.includes(needle)) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e !== "object") continue;
    if (e.kind === "restore") {
      out.push({ ...e, sheet: sheetId, ref });
      break;
    }
    if (e.sheet !== sheetId) continue;
    if (e.kind === "structure") {
      let source;
      try { source = mapRef(current, e.steps, true); } catch { break; }
      if (!source.ref) {
        if (source.recovered) out.push({ kind: "undo", ref, sheet: sheetId, version: e.version, by: e.by, at: e.at });
        break;
      }
      current = source.ref;
      needle = JSON.stringify(current);
    } else if (e.ref === current) out.push({ ...e, ref });
  }
  return out;
}

export async function cellImage(root, id, name) {
  if (!validBook(id) || !IMAGE_ID.test(name)) return;
  const path = join(root, id, name);
  const file = await stat(path).catch(() => null);
  if (!file?.isFile()) return;
  return { path, size: file.size, type: "image/" + name.split(".").at(-1) };
}
