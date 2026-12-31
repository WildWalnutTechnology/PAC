// Markdown 镜像：把文档树同步成 PAC_MIRROR_DIR 下的 .md 文件树（单向：应用 → 文件夹）。
// 索引 mirror-index.json 记录每个文件属于哪篇文档、内容哈希；外部改过的文件不会被动。
import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  readFile,
  rename,
  rmdir,
  stat,
  unlink,
  writeFile,
  constants,
} from "node:fs/promises";
import { basename, dirname, join, posix, relative } from "node:path";

const NOTICE = "此文件夹由 PAC Docs 自动生成。在这里修改不会同步回文档，请在 PAC Docs 中编辑。\n";
const NOTICE_NAME = "说明.md";
const INDEX_NAME = "mirror-index.json";
const MAX_NAME = 80;

export function sanitizeName(title) {
  const clean = String(title ?? "")
    .replace(/[/\\:*?"<>|\u0000-\u001f-]/g, "")
    .trim()
    .slice(0, MAX_NAME)
    .trim();
  return !clean || clean === "." || clean === ".." ? "无标题" : clean;
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 16);
const sidecar = (relPath) => relPath.replace(/\.md$/, " (文档).md");
const samePaths = (a, b) => a?.size === b.size && [...b].every(([id, path]) => a.get(id) === path);
const posixJoin = (...parts) => parts.filter(Boolean).join("/");
const relLink = (fromFile, toFile) => {
  let rel = posix.relative(posix.dirname(fromFile), toFile);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
};

export class Mirror {
  /** dir: 挂载点；没有或不可写就静默禁用（启动时记一条日志）。 */
  constructor({ dir, store, docs, log = console }) {
    this.dir = dir;
    this.store = store;
    this.docs = docs;
    this.log = log;
    this.enabled = false;
    this.indexFile = join(dirname(store.docsDir), INDEX_NAME);
    this.index = new Map(); // 镜像相对路径 -> {docId, hash}
    this.paths = undefined; // 上一轮完成时的 docId -> 镜像相对路径
    this.dirty = new Set(); // 等待重写的 docId
    this.full = false; // 等待全量对齐
    this.timer = undefined;
    this.syncing = Promise.resolve();
  }

  async init() {
    try {
      const info = await stat(this.dir).catch(() => null);
      if (!info?.isDirectory()) throw new Error("not a directory");
      await access(this.dir, constants.W_OK);
      this.enabled = true;
    } catch {
      this.log.warn?.(`docs mirror disabled: ${this.dir} is missing or not writable`);
      return;
    }
    try {
      const raw = await readFile(this.indexFile, "utf8");
      for (const [path, entry] of Object.entries(JSON.parse(raw))) {
        if (entry && typeof entry.docId === "string") this.index.set(path, entry);
      }
    } catch {}
    await this.resync();
  }

  /** 正文变化传 docId，只重写这一篇；树变化不传，全量对齐。内部 1s 防抖合并。 */
  schedule(id) {
    if (!this.enabled) return;
    if (id === undefined) this.full = true;
    else this.dirty.add(id);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.syncing = this.syncing
        .then(() => this.syncPending())
        .catch((error) => this.log.warn?.(`docs mirror sync failed: ${error}`));
    }, 1000);
  }

  // 开始前取走标记，对齐期间到达的修改留给下一轮；失败时放回。
  async syncPending() {
    const { full, dirty } = this;
    this.full = false;
    this.dirty = new Set();
    try {
      await this.resync(full ? undefined : dirty);
    } catch (error) {
      this.full ||= full;
      for (const id of dirty) this.dirty.add(id);
      throw error;
    }
  }

  /** 所有文档的镜像相对路径：目录用祖先标题，同级重名按顺序加 " (n)"。 */
  docPaths() {
    const metas = this.store.list();
    const byParent = new Map();
    for (const m of metas) {
      const key = m.parentId ?? "";
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(m);
    }
    for (const list of byParent.values())
      list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(b.id));
    const names = new Map(); // docId -> 本层段名
    for (const list of byParent.values()) {
      const seen = new Map();
      for (const m of list) {
        const base = sanitizeName(m.title);
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        names.set(m.id, n === 0 ? base : `${base} (${n + 1})`);
      }
    }
    const paths = new Map();
    const walk = (meta, dirParts) => {
      const name = names.get(meta.id) ?? sanitizeName(meta.title);
      if (!meta.isFolder) paths.set(meta.id, posixJoin(...dirParts, `${name}.md`));
      for (const child of byParent.get(meta.id) ?? []) walk(child, [...dirParts, name]);
    };
    for (const m of byParent.get("") ?? []) walk(m, []);
    return paths;
  }

  /** 写正文：资源复制到 _assets/ 并改成相对链接；[[doc:id|title]] 改成目标文档的相对链接。 */
  rewrite(markdown, relPath, paths) {
    const assets = new Set();
    let out = markdown.replace(/api\/assets\/([^\s)"]+)/g, (_m, file) => {
      assets.add(file);
      return relLink(relPath, `_assets/${file}`);
    });
    out = out.replace(/\[\[doc:([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_m, id, label) => {
      const target = paths.get(id);
      if (!target) return label || id;
      return `[${label || "文档"}](${relLink(relPath, target)})`;
    });
    return { markdown: out, assets: [...assets] };
  }

  async writeAtomic(absPath, content) {
    await mkdir(dirname(absPath), { recursive: true });
    const tmp = `${absPath}.${process.pid}.tmp`;
    await writeFile(tmp, content);
    await rename(tmp, absPath);
  }

  /**
   * 不传 dirty 时全量对齐；传了就只重写这些文档，其余索引条目原样保留。
   * 前提：fullMarkdown 只取决于本篇内容，同步块、子页面列表写成指令，不展开别的文档。
   */
  async resync(dirty) {
    if (!this.enabled) return;
    await this.writeAtomic(join(this.dir, NOTICE_NAME), `# 说明\n\n${NOTICE}`);
    const paths = this.docPaths();
    // 路径一变，别的文档里的相对链接也要跟着改。
    if (dirty && (!samePaths(this.paths, paths) || [...dirty].some((id) => !paths.has(id)))) dirty = undefined;
    const next = new Map();
    if (dirty) for (const [relPath, entry] of this.index) if (!dirty.has(entry.docId)) next.set(relPath, entry);
    for (const [id, relPath] of paths) {
      if (dirty && !dirty.has(id)) continue;
      try {
        const md = await this.docs.fullMarkdown(id);
        const { markdown, assets } = this.rewrite(md, relPath, paths);
        const abs = join(this.dir, relPath);
        const prev = this.index.get(relPath);
        const hash = sha(markdown);
        // 索引记得的文件被外部改过：留在原地，新内容写到旁边的 <名> (文档).md，记一条日志。
        let target = relPath;
        if (prev) {
          const cur = await readFile(abs).then(sha).catch(() => null);
          if (cur !== null && cur !== prev.hash) {
            this.log.warn?.(`docs mirror: ${relPath} modified externally, left in place`);
            target = sidecar(relPath);
          }
        }
        let skip = false;
        if (target !== relPath && this.index.get(target)?.hash === hash) skip = true;
        else {
          const cur = await readFile(join(this.dir, target)).then(sha).catch(() => null);
          if (cur === hash) skip = true;
          else await this.writeAtomic(join(this.dir, target), markdown);
        }
        next.set(target, { docId: id, hash });
        if (target !== relPath) next.set(relPath, { ...prev, docId: id });
        if (skip) void 0;
        for (const file of assets) {
          const src = join(this.store.assetsDir, file);
          const dst = join(this.dir, "_assets", file);
          await mkdir(dirname(dst), { recursive: true });
          // 资源按内容哈希命名，同名同大小就是同一份。mtime 不能用：copyFile 会写成新时间。
          const from = await stat(src).catch(() => null);
          const to = await stat(dst).catch(() => null);
          if (from && from.size !== to?.size) await copyFile(src, dst).catch(() => this.dirty.add(id));
        }
      } catch (error) {
        this.log.warn?.(`docs mirror: ${id} skipped: ${error}`);
        this.dirty.add(id);
        // 留住索引条目：否则下一轮认不出外部改动，会把它覆盖掉。
        for (const path of [relPath, sidecar(relPath)]) {
          const prev = this.index.get(path);
          if (prev && !next.has(path)) next.set(path, { ...prev, docId: id });
        }
      }
    }
    // 删掉索引里本轮不再生成、且没被外部改动的文件；清掉空目录。
    const removed = [];
    for (const [relPath, entry] of this.index) {
      if (next.has(relPath)) continue;
      const abs = join(this.dir, relPath);
      const cur = await readFile(abs).then(sha).catch(() => null);
      if (cur === null || cur !== entry.hash) {
        if (cur !== null)
          this.log.warn?.(`docs mirror: ${relPath} modified externally, left in place`);
        continue;
      }
      await unlink(abs).catch(() => {});
      removed.push(relPath);
    }
    for (const relPath of removed) {
      let dir = posix.dirname(relPath);
      while (dir && dir !== ".") {
        const gone = await rmdir(join(this.dir, dir)).then(
          () => true,
          () => false,
        );
        if (!gone) break;
        dir = posix.dirname(dir);
      }
    }
    this.index = next;
    this.paths = paths;
    await mkdir(dirname(this.indexFile), { recursive: true });
    await this.writeAtomic(
      this.indexFile,
      JSON.stringify(Object.fromEntries(this.index), null, 1),
    );
  }

  /**
   * 文件页传来的 ?target=：doc id 之外的形态（~/文档/…、文档/…、绝对路径）映射到镜像里的文档。
   * 返回 docId 或 null；命中不了就是镜像外的路径。
   */
  targetDocId(target) {
    if (!this.enabled || typeof target !== "string") return null;
    let p = target.trim().replace(/\\/g, "/");
    const dir = this.dir.replace(/\\/g, "/").replace(/\/+$/, "");
    if (p === dir) return null;
    if (p.startsWith(`${dir}/`)) p = p.slice(dir.length + 1);
    else if (p.startsWith("~/")) p = p.slice(2);
    else if (p.startsWith("/")) p = p.slice(1);
    p = p.replace(/\/+/g, "/").replace(/^\.\//, "");
    const root = basename(this.dir);
    if (p === root || p.startsWith(`${root}/`)) p = p.slice(root.length + 1);
    // The manifest mounts ~/文档 at /mirror. A same-named file in another folder is external.
    if (p.startsWith("文档/")) p = p.slice("文档/".length);
    return this.index.get(p)?.docId ?? null;
  }
}
