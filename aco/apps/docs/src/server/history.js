// 历史版本：/data/history/<docId>/index.json + <seq>.ydoc（全量 Yjs update）。
// 快照规则（README 有同款说明）：
//  - auto：内容变了，且距上个快照 ≥10min，或当前编辑者和上个快照的作者不是同一批。
//  - agent：一次 MCP 写之前，如果写作者和上次写作者不同，先存当前态（auto）；
//    写完成后再存一条 agent（作者=线程/Bot）。
//  - manual / restore / before-restore：界面手动保存、恢复时产生，永不淘汰。
//  每个文档最多 200 条，淘汰先删最老的 auto。

import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";

import { randomUUID } from "../shared/random.js";
import { schema } from "../shared/schema.js";
import { nodeToMarkdown } from "../shared/markdown.js";
import { listBlocks, blockId } from "../shared/blocks.js";
import { FRAGMENT } from "./collab.js";
import { who } from "../shared/who.js";

const CAP = 200;
const AUTO_INTERVAL_MS = 10 * 60 * 1000;


const sameAuthor = (a, b) => a && b && a.kind === b.kind && a.id === b.id;

const authorKey = (v) => (v ? `${v.kind}:${v.id}` : "anon:anon");

export class HistoryStore {
  constructor(dataDir) {
    this.dir = join(dataDir, "history");
    this.indexes = new Map(); // docId -> [entry]
    // 每个文档当前在线编辑者（kind:id -> visitor），onChange 累积。
    this.editors = new Map(); // docId -> Map
    // 上次 MCP 写作者，用来决定要不要先存 auto 快照。
    this.lastWriter = new Map(); // docId -> visitorKey
    this.locks = new Map();
  }

  async init() {
    await mkdir(this.dir, { recursive: true });
  }

  docDir(id) {
    return join(this.dir, id);
  }
  indexPath(id) {
    return join(this.docDir(id), "index.json");
  }

  async index(id) {
    if (this.indexes.has(id)) return this.indexes.get(id);
    try {
      const list = JSON.parse(await readFile(this.indexPath(id), "utf8"));
      this.indexes.set(id, list);
      return list;
    } catch {
      this.indexes.set(id, []);
      return [];
    }
  }

  async saveIndex(id) {
    await mkdir(this.docDir(id), { recursive: true });
    const tmp = `${this.indexPath(id)}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(this.indexes.get(id) ?? [], null, 2));
    await rename(tmp, this.indexPath(id));
  }

  serialized(id, fn) {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.catch(() => undefined);
    this.locks.set(id, settled);
    settled.then(() => {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    });
    return run;
  }

  noteEditor(docId, visitor) {
    if (!visitor) return;
    const m = this.editors.get(docId) ?? new Map();
    m.set(authorKey(visitor), who(visitor));
    this.editors.set(docId, m);
  }

  currentEditors(docId) {
    return [...(this.editors.get(docId)?.values() ?? [])];
  }

  async snapshot(docId, document, { reason, name, authors } = {}) {
    const update = document instanceof Uint8Array ? document : Y.encodeStateAsUpdate(document);
    return this.serialized(docId, async () => {
      const list = await this.index(docId);
      const seq = list.length ? list[list.length - 1].seq + 1 : 1;
      const entry = {
        seq,
        at: new Date().toISOString(),
        reason: reason ?? "auto",
        ...(name ? { name } : {}),
        authors: authors ?? this.currentEditors(docId),
      };
      await mkdir(this.docDir(docId), { recursive: true });
      const file = join(this.docDir(docId), `${seq}.ydoc`);
      const tmp = `${file}.${randomUUID()}.tmp`;
      await writeFile(tmp, update);
      await rename(tmp, file);
      list.push(entry);
      this.indexes.set(docId, list);
      // 淘汰：先删最老的 auto
      while (list.length > CAP) {
        const i = list.findIndex((e) => e.reason === "auto");
        if (i === -1) break;
        const [gone] = list.splice(i, 1);
        await unlink(join(this.docDir(docId), `${gone.seq}.ydoc`)).catch(() => undefined);
      }
      await this.saveIndex(docId);
      return entry;
    });
  }

  // onStoreDocument 里的自动快照判定。changed = 和上个快照内容不同（外面已判）。
  async maybeAutoSnapshot(docId, document) {
    const list = await this.index(docId);
    const last = list[list.length - 1];
    const now = Date.now();
    const editors = this.currentEditors(docId);
    const lastAuthors = new Set((last?.authors ?? []).map(authorKey));
    const curAuthors = new Set(editors.map(authorKey));
    const authorShift =
      [...curAuthors].some((k) => !lastAuthors.has(k)) && curAuthors.size > 0 && list.length > 0;
    const stale = !last || now - Date.parse(last.at) >= AUTO_INTERVAL_MS;
    if (!stale && !authorShift) return null;
    return this.snapshot(docId, document, { reason: "auto", authors: editors });
  }

  async beforeAgentWrite(docId, document, visitor) {
    const key = authorKey(visitor);
    if (this.lastWriter.get(docId) === key) return null;
    this.lastWriter.set(docId, key);
    return this.snapshot(docId, document, { reason: "auto", authors: this.currentEditors(docId) });
  }

  async afterAgentWrite(docId, document, visitor) {
    return this.snapshot(docId, document, { reason: "agent", authors: [who(visitor)] });
  }

  async list(id, limit = 100) {
    const list = await this.index(id);
    return list.slice(-limit).reverse();
  }

  async readUpdate(id, seq) {
    try {
      return await readFile(join(this.docDir(id), `${seq}.ydoc`));
    } catch {
      return null;
    }
  }

  // 快照 → PM doc JSON
  async docAtSeq(id, seq) {
    const update = await this.readUpdate(id, seq);
    if (!update) return null;
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, update);
    const pm = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment(FRAGMENT), schema());
    ydoc.destroy();
    return pm;
  }

  // 块级 diff：aSeq（或 "current"）→ bSeq。返回 [{blockId, change, before?, after?, pos}]
  async diff(id, aSeqDoc, bSeqDoc) {
    const blockMap = (pm) => {
      const m = new Map();
      listBlocks(pm).forEach((b, i) =>
        m.set(b.id ?? `#${i}`, { md: nodeToMarkdown(b.node.toJSON()), order: i }),
      );
      return m;
    };
    const A = blockMap(aSeqDoc);
    const B = blockMap(bSeqDoc);
    // 在 B 中保留 A 也有的块的相对顺序：最长递增子序列外的才算 moved，
    // 否则任何插入/删除都会让后面所有块的序号变化、全被标成 moved。
    const bSeqs = [...B.keys()].filter((id2) => A.has(id2)).map((id2) => A.get(id2).order);
    const keep = new Array(bSeqs.length).fill(false);
    if (bSeqs.length) {
      // patience sorting LIS
      const tails = [];
      const tailsIdx = [];
      const prev = new Array(bSeqs.length).fill(-1);
      for (let i = 0; i < bSeqs.length; i++) {
        let lo = 0;
        let hi = tails.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (bSeqs[tailsIdx[mid]] < bSeqs[i]) lo = mid + 1;
          else hi = mid;
        }
        if (lo > 0) prev[i] = tailsIdx[lo - 1];
        tailsIdx[lo] = i;
        if (lo === tails.length) tails.push(i);
        else tails[lo] = i;
      }
      let k = tailsIdx[tails.length - 1];
      while (k !== -1 && k !== undefined) {
        keep[k] = true;
        k = prev[k];
      }
    }
    const keptIds = new Set(
      [...B.keys()].filter((id2) => A.has(id2)).filter((id2, i) => keep[i]),
    );
    const out = [];
    for (const [id2, a] of A) {
      const b = B.get(id2);
      if (!b) out.push({ blockId: id2, change: "removed", before: a.md, pos: a.order });
      else if (b.md !== a.md)
        out.push({ blockId: id2, change: "changed", before: a.md, after: b.md });
      else if (!keptIds.has(id2))
        out.push({ blockId: id2, change: "moved", before: a.md, after: b.md });
    }
    for (const [id2, b] of B) {
      if (!A.has(id2)) out.push({ blockId: id2, change: "added", after: b.md });
    }
    return { diff: out, orderA: [...A.keys()], orderB: [...B.keys()] };
  }
}
