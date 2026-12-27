// 与个人模板一样按网关账号分区。跨工作簿只携带选项快照，不保存来源或工作簿权限。
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { VersionedStore } from "@t3tools/pac-app-sdk";
import { listSignature, reuseList } from "../shared/listCatalog.js";
import { valuesReader } from "./validation.js";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const missing = () => fail(404, "not_found", "没有找到这个个人列表，请刷新后重试");
const stale = () => fail(409, "list_changed", "个人列表已变化，请刷新后重新选择");
const outdated = () => fail(409, "source_changed", "原表或选项已变化，请重新打开列表核对");

function owner(visitor) {
  if (visitor?.kind !== "user" || !visitor.id) throw fail(403, "forbidden", "请使用 PAC 用户身份管理个人列表");
  return createHash("sha256").update(visitor.id).digest("hex");
}

function titleOf(name) {
  const title = typeof name === "string" ? name.trim() : "";
  if (!title || title.length > 80 || /[\u0000-\u001f\u007f]/.test(title))
    throw fail(400, "bad_title", "请输入 1 至 80 个字符的列表名称");
  return title;
}

function select(lists, id, version) {
  const entry = lists.find((v) => v.id === id);
  if (!entry) throw missing();
  if (!Number.isSafeInteger(version) || version < 1) throw fail(400, "bad_version", "请先选择个人列表");
  if (entry.version !== version) throw stale();
  return entry;
}

export class PersonalLists {
  constructor(dataDir, books) {
    this.store = new VersionedStore(join(dataDir, "personal-lists"));
    this.books = books;
  }

  async init() {
    await this.store.init();
    return this;
  }

  async list(visitor) {
    return (await this.store.read(owner(visitor)))?.lists ?? [];
  }

  async read(visitor, id, version) {
    return select(await this.list(visitor), id, version);
  }

  // 目录写入在账户内串行。单项版本独立，修改别的列表不会阻碍保存。
  async change(visitor, id, version, update) {
    const result = await this.store.write(owner(visitor), undefined, (catalog) => {
      const lists = catalog?.lists ?? [];
      const previous = id == null ? null : select(lists, id, version);
      const others = lists.filter((v) => v !== previous);
      if (!update) return { lists: others };
      const { title, rule } = update(previous);
      if (others.some((v) => v.title.toLowerCase() === title.toLowerCase()))
        throw fail(409, "list_exists", "已有同名个人列表，请改名或确认更新");
      const entry = { id: previous?.id ?? randomUUID(), version: (previous?.version ?? 0) + 1, title, rule };
      const next = [entry, ...others];
      if (next.length > 200 || Buffer.byteLength(JSON.stringify(next)) > 4 * 1024 * 1024)
        throw fail(413, "catalog_full", "我的列表最多保存 200 个列表、共 4 MiB，请先移除不再使用的列表");
      return { lists: next };
    });
    return update ? result.lists[0] : { ok: true };
  }

  async save(visitor, workbook, input) {
    owner(visitor);
    const title = titleOf(input.title);
    const doc = await this.books.getImportSource(workbook, visitor);
    if (input.expectedVersion !== doc.version) throw outdated();
    const sheet = doc.sheets.find((s) => s.id === input.sheet && !s.hidden);
    if (!sheet || !input.ruleId || typeof input.ruleId !== "string") throw outdated();
    let rule;
    try {
      rule = reuseList(doc, sheet, input.ruleId, valuesReader(doc), true);
    } catch {
      throw outdated();
    }
    if (listSignature(rule) !== input.signature) throw outdated();
    if ((rule.help != null && typeof rule.help !== "string") || rule.options.some((o) =>
      typeof o.color !== "string" || !/^#[a-f\d]{6}$/i.test(o.color)))
      throw fail(400, "bad_list", "请检查列表的输入提示和选项颜色");
    return this.change(visitor, input.listId, input.version, () => ({ title, rule }));
  }

  rename(visitor, id, input) {
    return this.change(visitor, id, input.version, (entry) => ({ title: titleOf(input.title), rule: entry.rule }));
  }

  remove(visitor, id, version) {
    return this.change(visitor, id, version, null);
  }
}
