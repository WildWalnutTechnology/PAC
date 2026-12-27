// 画板社区模板（飞书「使用画板社区模板」）：用户把画板（或选中的部分）发布到模板社区，
// 整个 Docs 实例共用，存在数据卷的 board-templates.json。插入时和内置模板一样粘贴到画板。

import { McpToolError } from "@t3tools/pac-app-sdk";

import { Snippets } from "./snippets.js";
import { randomUUID } from "../shared/random.js";
import { who } from "../shared/who.js";

export const MAX_BOARD_TEMPLATE_BYTES = 2 * 1024 * 1024;
const MAX = 500;

const bad = (message, code = "invalid_args", status = 400) =>
  Object.assign(new McpToolError(message), { code, status });

// 缩略图：取各元素 points 的外接矩形，归一化到 0..1，最多 60 个。
function previewOf(children) {
  const boxes = [];
  const visit = (el) => {
    if (!el || typeof el !== "object") return;
    if (Array.isArray(el.points) && el.points.length >= 2 && el.points.every((p) => Array.isArray(p) && p.length >= 2)) {
      const xs = el.points.map((p) => Number(p[0]));
      const ys = el.points.map((p) => Number(p[1]));
      if ([...xs, ...ys].every(Number.isFinite)) {
        const line = el.type === "arrow-line" || el.type === "vector-line" || el.type === "line";
        boxes.push({
          x: Math.min(...xs), y: Math.min(...ys),
          w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys),
          fill: typeof el.fill === "string" ? el.fill.slice(0, 32) : null,
          line,
        });
      }
    }
    if (Array.isArray(el.children)) el.children.forEach(visit);
  };
  children.forEach(visit);
  if (!boxes.length) return [];
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const W = Math.max(1, Math.max(...boxes.map((b) => b.x + b.w)) - minX);
  const H = Math.max(1, Math.max(...boxes.map((b) => b.y + b.h)) - minY);
  const s = Math.max(W, H);
  const r = (n) => Math.round(n * 1000) / 1000;
  return boxes.slice(0, 60).map((b) => ({
    x: r((b.x - minX) / s), y: r((b.y - minY) / s), w: r(b.w / s), h: r(b.h / s),
    ...(b.fill ? { fill: b.fill } : {}), ...(b.line ? { line: true } : {}),
  }));
}

export class BoardTemplates extends Snippets {
  constructor(dataDir, fileName = "board-templates.json") {
    super(dataDir, fileName);
  }

  /** 列表不带画板数据（可能很大），只带缩略信息。 */
  async list() {
    return (await this.read()).map(({ data, ...t }) => t);
  }

  add({ name, description, data }, visitor) {
    const title = String(name ?? "").trim().slice(0, 60);
    if (!title) throw bad("请填写模板名称");
    const children = data && Array.isArray(data.children) ? data.children : null;
    if (!children || !children.length) throw bad("画板内容为空");
    if (!children.every((c) => c && typeof c === "object" && typeof c.id === "string")) throw bad("画板数据格式不正确");
    const json = JSON.stringify({ children });
    if (Buffer.byteLength(json) > MAX_BOARD_TEMPLATE_BYTES) throw bad("模板超过 2MB，请减少内容后再发布", "too_large", 413);
    return this.serial(async () => {
      const list = await this.read();
      const item = {
        id: randomUUID(),
        name: title,
        ...(description && String(description).trim() ? { description: String(description).trim().slice(0, 200) } : {}),
        count: children.length,
        preview: previewOf(children),
        data: JSON.parse(json),
        createdAt: new Date().toISOString(),
        createdBy: who(visitor) ?? null,
      };
      list.unshift(item);
      await this.write(list.slice(0, MAX));
      const { data: _omit, ...meta } = item;
      return meta;
    });
  }

  /** 只能删除自己发布的模板。 */
  removeOwn(id, visitor) {
    return this.serial(async () => {
      const list = await this.read();
      const item = list.find((t) => t.id === id);
      if (!item) throw bad("模板不存在", "not_found", 404);
      if (!visitor?.id || item.createdBy?.id !== visitor.id) throw bad("只能删除自己发布的模板", "forbidden", 403);
      await this.write(list.filter((t) => t.id !== id));
      return { id, removed: true };
    });
  }
}
