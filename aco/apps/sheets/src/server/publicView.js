// 公开链接看到的表格：只读、去掉人员信息，外部数据换成算好的值。
import { createHash } from "node:crypto";

import { evaluateWorkbook, isFormulaCell, netCalls, parseRange, refName } from "../shared/formula.js";
import { importRefs, prepareImports } from "../shared/imports.js";
import { imageSource } from "../shared/imageSource.js";
import { literalCell } from "../shared/model.js";
import { permissionScope } from "../shared/permissions.js";
import { networkBatch, prepareNet } from "./net.js";

const EXTERNAL = /IMPORT(RANGE|DATA|FEED|HTML|XML)/i;
/** 引用了其他表格或网址的公开表格，隔这么久重新取一次数。 */
const EXTERNAL_TTL_MS = 60_000;
const KEEP = 8;

/**
 * 跨表引用和联网公式的来源不属于这份表格，访客也读不到。换成分享者有权看到的计算结果，
 * 其余公式原样保留。
 */
async function withoutSources(svc, doc, by) {
  const external = (sheet, ref) => isFormulaCell(sheet.cells[ref], sheet.styles[ref]) && EXTERNAL.test(sheet.cells[ref]);
  if (!doc.sheets.some((sheet) => Object.keys(sheet.cells).some((ref) => external(sheet, ref)))) return { doc, external: false };
  const imports = importRefs(doc).length ? await prepareImports(doc, (id) => svc.getImportSource(id, by)) : {};
  const net = await prepareNet(doc, netCalls, undefined, imports);
  const ends = new Map();
  const { values, spills } = evaluateWorkbook(doc.sheets, {
    ...imports, ...net, onSpill: (sheet, anchor, end) => ends.set(sheet + "!" + anchor, end),
  });
  const sheets = doc.sheets.map((sheet) => {
    const cells = { ...sheet.cells };
    for (const ref of Object.keys(sheet.cells)) {
      if (!external(sheet, ref)) continue;
      const own = values[sheet.name]?.[ref];
      if (own == null) delete cells[ref];
      else cells[ref] = literalCell(own);
      const end = ends.get(sheet.id + "!" + ref);
      if (!end) continue;
      const { c0, r0, c1, r1 } = parseRange(ref + ":" + end);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const at = refName(c, r);
        const value = spills[sheet.name]?.[at];
        if (at !== ref && value != null && value !== "") cells[at] = literalCell(value);
      }
    }
    return { ...sheet, cells };
  });
  return { doc: { ...doc, sheets }, external: true };
}

// 评论、保护范围和日期提醒都带着人员账号，访客也用不到。
function publicSheet(sheet) {
  const styles = {};
  for (const [ref, style] of Object.entries(sheet.styles)) {
    const { remind: _people, ...rest } = style;
    styles[ref] = rest;
  }
  return { ...sheet, styles, comments: {}, protected: [] };
}

function filesOf(sheets) {
  const ids = new Set();
  for (const sheet of sheets) for (const style of Object.values(sheet.styles)) for (const file of style.files ?? []) ids.add(file.id);
  return ids;
}

/** 表格里实际用到的网络图片。访客只能让服务器取这些地址。 */
function picturesOf(sheets) {
  const urls = new Set();
  const add = (value) => { const src = imageSource(value); if (src) urls.add(src); };
  for (const sheet of sheets) {
    for (const image of sheet.images) add(image.src);
    for (const style of Object.values(sheet.styles)) if (style.img) add(style.img);
  }
  if (sheets.some((sheet) => Object.values(sheet.cells).some((raw) => typeof raw === "string" && /^=.*IMAGE\s*\(/is.test(raw))))
    evaluateWorkbook(sheets, { onImage: (_sheet, _ref, image) => add(image.src) });
  return urls;
}

const missing = () => Object.assign(new Error("链接无效或已停止分享"), { status: 404, code: "not_found" });

export class PublicViews {
  constructor(svc, links) {
    this.svc = svc;
    this.links = links;
    this.cache = new Map(); // workbook -> { version, by, until, view: Promise }
  }

  async open(token) {
    const share = this.links.find(token);
    if (!share) throw missing();
    const meta = await this.svc.metadata(share.workbook).catch(() => null);
    if (!meta || meta.deletedAt) throw missing();
    let entry = this.cache.get(share.workbook);
    if (!entry || entry.version !== meta.version || entry.token !== token || Date.now() >= entry.until) {
      const next = { version: meta.version, token, until: Infinity };
      next.view = this.build(share).then((view) => {
        if (view.external) next.until = Date.now() + EXTERNAL_TTL_MS;
        return view;
      });
      next.view.catch(() => { if (this.cache.get(share.workbook) === next) this.cache.delete(share.workbook); });
      this.cache.delete(share.workbook);
      this.cache.set(share.workbook, next);
      if (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value);
      entry = next;
    }
    const view = await entry.view;
    // 取数期间可能刚停止分享。
    if (this.links.find(token) !== share) throw missing();
    return { workbook: share.workbook, view };
  }

  async build({ workbook, by }) {
    const source = await this.svc.get(workbook);
    if (source.deletedAt) throw missing();
    const { doc, external } = await withoutSources(this.svc, source, by);
    const sheets = doc.sheets.map(publicSheet);
    const body = JSON.stringify({
      title: source.title, version: source.version, updatedAt: source.updatedAt,
      settings: { copy: permissionScope(source, "copy"), export: "owner" },
      sheets,
    });
    return {
      body, external, files: filesOf(sheets), pictures: picturesOf(sheets),
      etag: '"' + createHash("sha256").update(body).digest("base64url").slice(0, 27) + '"',
    };
  }

  async images(view, calls) {
    const allowed = (call) => call?.fn === "IMAGE" && Array.isArray(call.args) && call.args.length === 1 && view.pictures.has(call.args[0]);
    if (!Array.isArray(calls) || calls.length > 50 || !calls.every(allowed))
      throw Object.assign(new Error("只能读取这份表格里的图片"), { status: 403, code: "forbidden" });
    return networkBatch(calls);
  }
}
