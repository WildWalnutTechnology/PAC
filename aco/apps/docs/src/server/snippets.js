// 局部模板（飞书「在文档中使用局部模板」）：把选中的若干块存成模板，在任意文档里一键插入。
// 存在数据卷的 snippets.json，整个 Docs 实例共用。

import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { McpToolError } from "@t3tools/pac-app-sdk";

import { schema, BLOCK_ID_ATTR } from "../shared/schema.js";
import { randomUUID } from "../shared/random.js";
import { who } from "../shared/who.js";

const MAX = 200;

function clean(node) {
  if (node.attrs && BLOCK_ID_ATTR in node.attrs) node.attrs = { ...node.attrs, [BLOCK_ID_ATTR]: null };
  if (Array.isArray(node.marks)) {
    node.marks = node.marks.filter((m) => m.type !== "comment");
    if (!node.marks.length) delete node.marks;
  }
  if (Array.isArray(node.content)) node.content.forEach(clean);
  return node;
}

export class Snippets {
  // 同一套存储也用于整篇的自定义模板（templates.json，飞书「使用自定义模板」）
  constructor(dataDir, fileName = "snippets.json") {
    this.file = join(dataDir, fileName);
    this.dir = dataDir;
    this.chain = Promise.resolve();
  }

  async read() {
    try {
      const list = JSON.parse(await readFile(this.file, "utf8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  async write(list) {
    await mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(list));
    await rename(tmp, this.file);
  }

  serial(fn) {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }

  list() {
    return this.read();
  }

  add({ name, content, description }, visitor) {
    const title = String(name ?? "").trim().slice(0, 60);
    if (!title) throw Object.assign(new McpToolError("请填写模板名称"), { code: "invalid_args", status: 400 });
    if (!Array.isArray(content) || !content.length || content.length > 2000) {
      throw Object.assign(new McpToolError("模板内容为空"), { code: "invalid_args", status: 400 });
    }
    const nodes = content.map((n) => clean(structuredClone(n)));
    // 校验结构：每块都必须是合法的顶层内容块。
    schema().nodeFromJSON({ type: "doc", content: nodes }).check();
    return this.serial(async () => {
      const list = await this.read();
      const item = { id: randomUUID(), name: title, ...(description ? { description: String(description).slice(0, 200) } : {}), content: nodes, createdAt: new Date().toISOString(), createdBy: who(visitor) ?? null };
      list.unshift(item);
      await this.write(list.slice(0, MAX));
      return item;
    });
  }

  async get(id) {
    const item = (await this.read()).find((s) => s.id === id);
    if (!item) throw Object.assign(new McpToolError("模板不存在"), { code: "not_found", status: 404 });
    return item;
  }

  remove(id) {
    return this.serial(async () => {
      const list = await this.read();
      const next = list.filter((s) => s.id !== id);
      await this.write(next);
      return { id, removed: next.length !== list.length };
    });
  }
}
